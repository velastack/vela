#!/usr/bin/env bash
# CI's ShellCheck: one pinned release, fetched once and kept in the Actions
# cache.
#
# `npm run lint:sh` runs the `shellcheck` npm package, which is only a wrapper:
# when it has no binary it asks the GitHub API for the newest ShellCheck release
# and downloads that, in every job. That broke CI in three ways with no change
# here - a new release brought a new warning, the unauthenticated API call hit
# its rate limit (403), and the download timed out (504). The wrapper validates
# SHELLCHECKJS_RELEASE but never uses it (4.1.0), so that cannot pin anything;
# SHELLCHECKJS_BIN it does honour, and with it the wrapper downloads nothing.
#
# So this puts the release named below in a directory the workflow caches, and
# points the wrapper at it for the steps that follow. To move to a newer
# ShellCheck, change `version`: the cache key is a hash of this file.
#
# Linux only. Outside CI the wrapper still fetches the newest release itself.
set -euo pipefail

version=v0.12.0

dir=${SHELLCHECK_DIR:-$HOME/.cache/vela-shellcheck}
bin="$dir/shellcheck"

installed() {
	[ -x "$bin" ] || return 1
	[ "$("$bin" --version | awk '$1 == "version:" {print $2}')" = "${version#v}" ]
}

if ! installed; then
	name="shellcheck-$version"
	tmp=$(mktemp -d)
	trap 'rm -rf "$tmp"' EXIT
	curl --fail --silent --show-error --location --retry 5 --retry-all-errors \
		--output "$tmp/$name.tar.xz" \
		"https://github.com/koalaman/shellcheck/releases/download/$version/$name.linux.$(uname -m).tar.xz"
	mkdir -p "$dir"
	tar -xJf "$tmp/$name.tar.xz" -C "$dir" --strip-components=1 "$name/shellcheck"
	installed || { echo "$bin is not ShellCheck $version" >&2; exit 1; }
fi

echo "ShellCheck $version at $bin"
if [ -n "${GITHUB_ENV:-}" ]; then
	echo "SHELLCHECKJS_BIN=$bin" >> "$GITHUB_ENV"
fi
