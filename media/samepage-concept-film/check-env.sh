#!/bin/sh
set -eu
cd "$(dirname "$0")"

if [ "$(dpkg --print-architecture)" != amd64 ]; then
    printf '%s\n' '基线环境使用 Debian amd64。' >&2
    exit 1
fi

mismatch=0
while IFS='=' read -r package expected; do
    actual=$(dpkg-query -W -f='${Version}' "$package" 2>/dev/null || :)
    if [ "$actual" != "$expected" ]; then
        printf '%s 需要 %s，当前为 %s\n' "$package" "$expected" "${actual:-未安装}" >&2
        mismatch=1
    fi
done < debian-amd64.lock
[ "$mismatch" -eq 0 ]

sha256sum -c system-fonts.sha256
sha256sum -c inputs.sha256
