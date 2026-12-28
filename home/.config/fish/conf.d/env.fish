# Environment shared by both platforms. Platform-specific VALUES live in the
# overlay fragments (10-darwin.fish / 00-omarchy.fish / 00-cachyos.fish), never behind a uname
# test here.
set -gx LANG en_US.UTF-8
# Keep firecrawl-local on this machine: no cloud search, no cloud fallback for blocked pages.
set -gx FIRECRAWL_CLOUD off
