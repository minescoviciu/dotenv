#!/usr/bin/env python3

"""Open an AWS resource id in the console, signed in through IAM Identity Center.

    aws-console.py sg-0052a134f1040f1e2
    aws-console.py --print vpc-0cafeecef4901f484 subnet-05bf3dd9e436c5dcc
    aws-console.py --profile devops i-008208670e2ff5fe2
    aws-console.py --publish

A bare console URL sends the browser to the login page, because it names no
account and no role. This wraps the URL in an access portal link instead:

    <sso_start_url>/#/console?account_id=..&role_name=..&destination=<url>

The portal signs the browser in, picks the account and role, then forwards to
the page. Account, role and region come from a profile in ~/.aws/config, taken
from --profile, else $AWS_PROFILE, else $AWS_CONSOLE_PROFILE, else `default`.
Set $AWS_CONSOLE_PROFILE to give links a home account when no profile is active.

The URL opens on the desktop, not here: wezterm.py sets WezTerm's `open-web`
user var (OSC 1337), which wezterm/wezterm.lua turns into wezterm.open_with.
That matters over ssh, where the browser lives on the far end of the terminal.

--publish announces this shell's account instead of opening anything, by setting
the `aws-portal` user var to `<portal prefix>\t<region>`. wezterm/wezterm.lua
rebuilds its hyperlink rules from that, so clicking an id in terminal output
lands in the same account this shell is using. The value is also recorded per
pane for the tmux pane-focus-in hook, which re-announces on focus because
WezTerm applies the override per window rather than per pane.

The page tables live in wezterm/aws-pages.json, shared with wezterm.lua so the
two paths cannot drift apart.
"""

import argparse
import configparser
import json
import os
import re
import stat
import sys
import urllib.parse

HERE = os.path.dirname(os.path.realpath(__file__))
PAGES = os.path.join(os.path.dirname(HERE), 'wezterm', 'aws-pages.json')

sys.path.insert(0, HERE)
try:
    import wezterm
except ImportError:
    wezterm = None


def fail(message):
    raise SystemExit('aws-console: %s' % message)


def pages():
    """The id and ARN tables, shared with wezterm.lua."""
    try:
        with open(PAGES) as handle:
            table = json.load(handle)
    except (OSError, ValueError) as error:
        fail('cannot read %s: %s' % (PAGES, error))
    ids = {entry['prefix']: entry['page'] for entry in table['ids']}
    arns = [(re.compile(entry['regex']), entry['destination'])
            for entry in table['arns']]
    return ids, arns


def aws_config():
    parser = configparser.RawConfigParser()
    try:
        parser.read(os.path.expanduser('~/.aws/config'))
    except configparser.Error as error:
        fail('cannot parse ~/.aws/config: %s' % error)
    return parser


def profile_section(parser, name):
    """~/.aws/config names the default profile [default] and the rest [profile x]."""
    for candidate in ('profile %s' % name, name):
        if parser.has_section(candidate):
            return parser[candidate]
    fail('no profile %r in ~/.aws/config' % name)


def portal_prefix(parser, profile):
    """Account, role and start URL for `profile`, as the first half of a portal link."""
    section = profile_section(parser, profile)
    for key in ('sso_account_id', 'sso_role_name', 'sso_session'):
        if key not in section:
            fail('profile %r has no %s (is it an Identity Center profile?)'
                 % (profile, key))
    session = 'sso-session %s' % section['sso_session']
    if not parser.has_section(session):
        fail('no [%s] in ~/.aws/config' % session)
    start_url = parser[session].get('sso_start_url')
    if not start_url:
        fail('[%s] has no sso_start_url' % session)
    return '%s/#/console?account_id=%s&role_name=%s&destination=' % (
        start_url.rstrip('/'), section['sso_account_id'], section['sso_role_name'])


def destination(token, region, ids, arns):
    """Console URL for one resource id or ARN, or None if the shape is unknown."""
    for pattern, template in arns:
        match = pattern.search(token)
        if match:
            return re.sub(r'\$(\d)',
                          lambda hole: match.group(int(hole.group(1))),
                          template)

    prefix = token.rsplit('-', 1)[0] if '-' in token else ''
    page = ids.get(prefix)
    if not page:
        return None
    return page.replace('{region}', region) + token


def send_user_var(name, value):
    """Set a WezTerm user var on this terminal. False if there was nowhere to write.

    wezterm.py is the sibling module that owns those escape sequences, so import
    it and call in rather than spawning it.
    """
    if not wezterm:
        return False
    tty_path = wezterm.get_target_tty()
    if not tty_path:
        return False
    with open(tty_path, 'w') as tty_file:
        wezterm.set_user_var(tty_file, value, var_name=name)
    return True


def open_url(url):
    """Open `url` on the desktop. Printing is the fallback: a url on stdout is
    still useful when there is no terminal to write to."""
    if not send_user_var('open-web', url):
        print(url)


def state_dir():
    """Directory holding each pane's announcement, or None if it is not ours.

    Scoped by uid so a second user on the box is not locked out of a 0700
    directory owned by the first. Created with mkdir rather than makedirs so a
    symlink planted in a sticky /tmp cannot redirect the write: lstat then
    rejects anything that is not a plain directory we own and only we can write.
    """
    path = '/tmp/wezterm-aws-portal-%d' % os.getuid()
    try:
        os.mkdir(path, 0o700)
    except FileExistsError:
        pass
    except OSError:
        return None
    try:
        info = os.lstat(path)
    except OSError:
        return None
    if not stat.S_ISDIR(info.st_mode):
        return None
    if info.st_uid != os.getuid() or info.st_mode & 0o077:
        return None
    return path


def pane_key():
    """`<tmux server pid>-<pane>`, or None outside tmux.

    Pane ids restart at %0 with every new tmux server, so the server pid has to
    be part of the key. $TMUX is `<socket>,<server pid>,<session>`, which saves
    asking tmux for it.
    """
    pane = os.environ.get('TMUX_PANE')
    tmux = os.environ.get('TMUX')
    if not pane or not tmux:
        return None
    fields = tmux.split(',')
    if len(fields) < 2 or not fields[1].isdigit():
        return None
    return '%s-%s' % (fields[1], pane.lstrip('%'))


def remember(announcement):
    """Record this pane's announcement for the tmux pane-focus-in hook.

    Focus events reach tmux, not the shell, so the hook cannot ask the shell what
    its profile is. It reads what this leaves behind instead.
    """
    key = pane_key()
    directory = state_dir()
    if not key or not directory:
        return
    path = os.path.join(directory, key)
    try:
        handle = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(handle, 'w') as state:
            state.write(announcement)
    except OSError:
        pass


def publish(parser, profile):
    """Announce which account and region this shell's links belong to."""
    prefix = portal_prefix(parser, profile)
    region = profile_section(parser, profile).get('region', 'us-east-1')
    announcement = '%s\t%s' % (prefix, region)
    remember(announcement)
    send_user_var('aws-portal', announcement)
    return 0


def parse_args(ids):
    parser = argparse.ArgumentParser(
        prog='aws-console.py',
        description='Open an AWS resource id or ARN in the console, via the '
                    'IAM Identity Center access portal.',
        epilog='ids: %s. arns: eks cluster or nodegroup, iam role/policy/user, '
               's3 bucket.' % ', '.join(sorted(ids)))
    parser.add_argument('--profile', help='profile in ~/.aws/config')
    parser.add_argument('--region', help='override the profile region')
    parser.add_argument('--print', dest='show', action='store_true',
                        help='write the url to stdout instead of opening it')
    parser.add_argument('--publish', action='store_true',
                        help="announce this shell's account to the terminal")
    parser.add_argument('tokens', nargs='*', metavar='ID',
                        help='resource id or ARN')
    return parser, parser.parse_args()


def main():
    ids, arns = pages()
    parser, args = parse_args(ids)

    profile = (args.profile or os.environ.get('AWS_PROFILE')
               or os.environ.get('AWS_CONSOLE_PROFILE') or 'default')
    config = aws_config()

    if args.publish:
        return publish(config, profile)

    if not args.tokens:
        parser.print_usage(sys.stderr)
        return 2

    prefix = portal_prefix(config, profile)
    region = args.region or profile_section(config, profile).get('region',
                                                                 'us-east-1')

    status = 0
    for token in args.tokens:
        target = destination(token, region, ids, arns)
        if not target:
            print('aws-console: do not know how to open %r' % token,
                  file=sys.stderr)
            status = 1
            continue
        url = prefix + urllib.parse.quote(target, safe='')
        if args.show:
            print(url)
        else:
            open_url(url)
    return status


if __name__ == '__main__':
    sys.exit(main())
