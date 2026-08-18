# kubectl shell completion.
#
# Regenerated on each shell start rather than cached to a file: the generator
# costs ~30ms, and a cache would silently go stale when kubectl is upgraded.
#
# Sourced, not executed: left non-executable so the rc block picks it up. The
# .sh extension means both bash and zsh source it, hence the per-shell branch.

# Interactive shells only -- completion is useless otherwise, and this keeps the
# cost off scripts that source the rc file.
case $- in
    *i*) ;;
    *) return 0 ;;
esac

command -v kubectl >/dev/null 2>&1 || return 0

if [ -n "${BASH_VERSION:-}" ]; then
    source <(kubectl completion bash)
elif [ -n "${ZSH_VERSION:-}" ]; then
    source <(kubectl completion zsh)
fi
