#!/bin/zsh
exec "${0:A:h}/open-ios.command" --first-boot --prepared --setup-only "$@"
