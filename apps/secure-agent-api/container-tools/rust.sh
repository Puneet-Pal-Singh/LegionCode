#!/bin/sh
# Expand the pinned compiler once per sandbox, even across simultaneous builds.
set -eu
tool=${0##*/}
version=/opt/legioncode/rustc-version
if [ "$tool" = rustc ] && [ "$#" -eq 1 ] && [ "$1" = --version ] && [ -s "$version" ]; then
    exec cat "$version"
fi

root=/opt/legioncode/rust
if [ ! -d "$root" ]; then
    (
        flock -x 9
        [ ! -d "$root" ] || exit 0
        stage=$(mktemp -d "$root.XXXXXX")
        trap 'rm -r "$stage"' EXIT
        for package in /opt/legioncode/rust-packages/*.deb; do
            dpkg-deb -x "$package" "$stage"
        done
        mv -T "$stage" "$root"
        trap - EXIT
    ) 9>"$root.lock"
fi

export LD_LIBRARY_PATH="$root/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
exec "$root/usr/bin/$tool" "$@"
