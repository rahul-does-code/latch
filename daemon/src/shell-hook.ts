/** The line for ~/.zshrc. It only runs Latch inside a shell that Latch serves. */
export const SHELL_HOOK_LINE = '[[ -n $LATCH_SESSION ]] && eval "$(latch shell-hook)"';

/** zsh that makes `open <file>` show the file on the phone. Everything else goes to the real `open`. */
export function shellHook(): string {
  return `# To use this, add the next line to ~/.zshrc:
#   ${SHELL_HOOK_LINE}
if [[ -n $LATCH_SESSION && -z $TMUX ]]; then
  function open {
    if (( $# == 1 )) && [[ $1 != -* && -f $1 ]]; then
      latch open -- "$1"
    else
      command open "$@"
    fi
  }
fi
`;
}
