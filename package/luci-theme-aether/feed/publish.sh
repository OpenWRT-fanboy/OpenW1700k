#!/bin/sh
# Publish released packages as a signed apk feed on the gh-pages branch.
#
#   feed/publish.sh            show what would be published
#   feed/publish.sh --push     publish it
#
# Only packages attached to public GitHub releases go in, so the feed can never
# be ahead of the Releases page. The private key stays on this computer.
set -e
P=$(cd "$(dirname "$0")/.." && pwd)
REPO=${REPO:-mindwolf80/luci-theme-aether}
APK=${APK:?set APK to the OpenWrt apk host tool}
KEY=${KEY:?set KEY to the feed signing private key}
PUB=$P/feed/aether-feed.pem
KEEP=3		# releases offered, newest first

[ -r "$KEY" ] || { echo "signing key not found: $KEY" >&2; exit 1; }
openssl pkey -in "$KEY" -pubout 2>/dev/null | cmp -s - "$PUB" || { echo "feed/aether-feed.pem does not belong to $KEY" >&2; exit 1; }

W=$(mktemp -d)
trap 'rm -rf "$W"' EXIT
for tag in $(gh release list -R "$REPO" --exclude-drafts --exclude-pre-releases -L "$KEEP" --json tagName --jq '.[].tagName'); do
	mkdir "$W/dl"
	gh release download "$tag" -R "$REPO" -D "$W/dl" -p '*.apk' -p sha256sums
	(cd "$W/dl" && sha256sum -c sha256sums)
	# sha256sum -c ignores files it does not list; never sign those
	for f in "$W"/dl/*.apk; do
		awk -v f="${f##*/}" '$2 == f { n = 1 } END { exit !n }' "$W/dl/sha256sums" ||
			{ echo "$tag: ${f##*/} is not in sha256sums" >&2; exit 1; }
	done
	mv "$W"/dl/*.apk "$W/"
	rm -r "$W/dl"
done

cp "$PUB" "$P/feed/setup.sh" "$P/feed/index.html" "$W/"
touch "$W/.nojekyll"
(cd "$W" && "$APK" mkndx --allow-untrusted --sign-key "$KEY" --output packages.adb ./*.apk)

# owut and Attended Sysupgrade look package versions up in index.json, next to
# packages.adb: the newest version of each package, by name
(cd "$W" && ls ./*.apk | sort -V | sed -nE 's|^\./(.+)-([0-9][^-]*-r[0-9]+)\.apk$|\1 \2|p' |
	jq -Rn '{version: 2, architecture: "noarch", packages: ([inputs | split(" ") | {(.[0]): .[1]}] | add)}' > index.json)
jq -e '.packages["luci-theme-aether"]' "$W/index.json" >/dev/null

# check it the way a router does: only our public key, nothing untrusted
mkdir "$W/.keys"
cp "$PUB" "$W/.keys/"
"$APK" verify --keys-dir "$W/.keys" "$W/packages.adb"
rm -r "$W/.keys"
ls -l "$W"

[ "$1" = --push ] || { echo "Nothing published. Run again with --push."; exit 0; }

cd "$W"
git init -q -b gh-pages
git config user.name "$(git -C "$P" log -1 --format=%an)"
git config user.email "$(git -C "$P" log -1 --format=%ae)"
git add -A
git commit -q -m "Feed: $(ls ./*.apk | sort -V | tail -1 | sed 's|^\./||')"
# one commit only: old packages live on the Releases page, not in history
git push -q -f "https://github.com/$REPO.git" gh-pages
echo "Published to https://$(echo "$REPO" | sed 's|/|.github.io/|')/"
