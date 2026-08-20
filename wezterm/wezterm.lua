local wezterm = require 'wezterm'
local config = {}

config.hyperlink_rules = wezterm.default_hyperlink_rules()

table.insert(config.hyperlink_rules, {
  regex = [[(SW-\d+)]],
  format = 'https://example.com/$1',
})

-- AWS resource ids and ARNs open the matching console page.
--
-- A bare console URL names no account, so AWS shows the login page. When a shell
-- announces its profile (aws-console.py --publish sets the `aws-portal` user var)
-- the handler at the bottom of this file rebuilds these rules to route through the
-- access portal instead, which signs in and picks the account and role. Until then
-- the plain URLs are used, so nothing depends on the announcement arriving.
--
-- The page tables come from aws-pages.json, shared with scripts/aws-console.py so
-- the click path and the awsopen command cannot drift apart.
local aws_pages = (function()
  local path = wezterm.config_dir .. '/aws-pages.json'
  local file = io.open(path)
  if not file then
    wezterm.log_error('wezterm.lua: no ' .. path .. ', AWS links disabled')
    return nil
  end
  local text = file:read('a')
  file:close()
  local ok, parsed = pcall(wezterm.json_parse, text)
  if not ok or type(parsed) ~= 'table' then
    wezterm.log_error('wezterm.lua: could not parse ' .. path .. ', AWS links disabled')
    return nil
  end
  return parsed
end)()

-- Used until a shell announces its own. ARN rules ignore it and take the region
-- out of the ARN.
local default_region = os.getenv('AWS_REGION') or os.getenv('AWS_DEFAULT_REGION')
    or 'us-west-2'

local function urlencode(text)
  return (text:gsub('[^%w%-%.%_%~]', function(char)
    return string.format('%%%02X', string.byte(char))
  end))
end

-- Percent-encode a destination while leaving $1 style captures alone: the portal
-- carries the console URL as a query value, but wezterm still has to see the
-- captures. Resource ids and regions need no encoding, so splicing them in raw is
-- safe. aws-pages.json keeps `+` out of the IAM classes for the same reason.
local function encode_destination(template)
  local parts = {}
  local index = 1
  while true do
    local start, stop = template:find('%$%d', index)
    if not start then
      parts[#parts + 1] = urlencode(template:sub(index))
      break
    end
    parts[#parts + 1] = urlencode(template:sub(index, start - 1))
    parts[#parts + 1] = template:sub(start, stop)
    index = stop + 1
  end
  return table.concat(parts)
end

-- `portal` is nil for plain console links, or the access portal prefix that
-- already carries account_id and role_name and ends in `destination=`.
local function aws_rules(portal, region)
  local rules = {}
  if not aws_pages then
    return rules
  end

  local function add(regex, destination)
    rules[#rules + 1] = {
      regex = regex,
      format = portal and (portal .. encode_destination(destination)) or destination,
    }
  end

  for _, entry in ipairs(aws_pages.ids or {}) do
    -- Each id is the prefix plus 8 hex digits (old form) or 17 (current form).
    add([[\b(]] .. entry.prefix .. [[-(?:[0-9a-f]{8}|[0-9a-f]{17}))\b]],
        (entry.page:gsub('{region}', region)) .. '$1')
  end
  for _, entry in ipairs(aws_pages.arns or {}) do
    add(entry.regex, entry.destination)
  end
  return rules
end

-- Everything above this point is fixed. The AWS rules get rebuilt on every
-- announcement, so they are kept out of the snapshot.
local static_rules = config.hyperlink_rules

local function all_rules(portal, region)
  local rules = {}
  for _, rule in ipairs(static_rules) do
    rules[#rules + 1] = rule
  end
  for _, rule in ipairs(aws_rules(portal, region)) do
    rules[#rules + 1] = rule
  end
  return rules
end

config.hyperlink_rules = all_rules(nil, default_region)

-- config.font = wezterm.font("CaskaydiaCove Nerd Font")
config.font = wezterm.font("JetBrainsMono Nerd Font Mono")
-- config.font = wezterm.font("Iosevka Nerd Font Mono")
config.color_scheme = "Catppuccin Mocha"
--config.color_scheme = "Tokyo Night" -- Macchiato"

config.native_macos_fullscreen_mode = true
config.hide_tab_bar_if_only_one_tab = true
config.window_decorations = "RESIZE"
config.tab_bar_at_bottom = true
config.font_size = 15.0
config.audible_bell = "SystemBeep"
config.inactive_pane_hsb = {
    saturation = 1.0,
    brightness = 0.5,
}
config.window_padding = {
  left = '1cell',
  right = '1cell',
  top = '0.3cell',
  bottom = '0cell',
}

-- Enable CSI u mode for better key handling
-- This makes WezTerm send proper escape sequences for modified keys like Shift+Enter
-- Can be toggled with Ctrl+Shift+U
config.enable_csi_u_key_encoding = true

-- Keybindings
config.keys = {
  -- Toggle CSI u mode on/off with Ctrl+Shift+U
  {
    key = 'U',
    mods = 'CTRL|SHIFT',
    action = wezterm.action_callback(function(window, pane)
      local overrides = window:get_config_overrides() or {}
      if overrides.enable_csi_u_key_encoding == false then
        overrides.enable_csi_u_key_encoding = true
        window:toast_notification('WezTerm', 'CSI u mode enabled', nil, 3000)
      else
        overrides.enable_csi_u_key_encoding = false
        window:toast_notification('WezTerm', 'CSI u mode disabled (legacy mode)', nil, 3000)
      end
      window:set_config_overrides(overrides)
    end),
  },
}

wezterm.on("user-var-changed", function(window, pane, name, value)
    if name == "open-web" then
        wezterm.open_with(value)
    elseif name == "aws-portal" then
        -- A shell announced which account and region its links belong to, as
        -- `<portal prefix>\t<region>`. Overrides are per window, so with two
        -- profiles side by side the last announcement wins; the tmux
        -- pane-focus-in hook re-announces so the active pane governs.
        local overrides = window:get_config_overrides() or {}
        -- pane-focus-in fires on every pane switch and on every client attach,
        -- so skip the rebuild when nothing actually changed.
        if overrides.aws_portal_announced == value then
            return
        end

        local prefix, region = value:match('^(.-)\t(.*)$')
        if not prefix then
            prefix, region = value, default_region
        end
        -- The value arrives from whatever wrote to this tty, and becomes the
        -- start of every AWS link, so only take an obvious portal URL.
        if not prefix:match('^https://') then
            prefix = nil
        end

        overrides.aws_portal_announced = value
        overrides.hyperlink_rules = all_rules(prefix, region ~= '' and region or default_region)
        window:set_config_overrides(overrides)
    end
end)

return config
