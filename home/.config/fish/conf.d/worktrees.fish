# Worktree shortcuts over `git wt` (home/.local/bin/git-wt), after dmmulroy's wt* functions.
# wt / wtd / wtcd change directory, so they are functions, not aliases.

function wt -d "git wt add <branch> [base], then cd into it"
    set -l out (git wt add $argv); or return
    cd $out[-1]
end

function wtd -d "git wt review <branch> [dir]: detached checkout of origin/<branch>, then cd"
    set -l out (git wt review $argv); or return
    cd $out[-1]
end

function wtcd -d "cd into a worktree of this repository"
    set -l trees (git wt trees); or return
    cd $trees/$argv[1]
end

alias wtl='git wt list'
alias wtr='git wt remove'
alias wtp='git worktree prune --verbose'
