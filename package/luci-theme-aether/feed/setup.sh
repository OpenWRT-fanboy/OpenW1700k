#!/bin/sh
# Add the Aether theme feed to an OpenWrt 25.12 router. Run it on the router.
# Safe to run again. It adds the feed and its public key, installs the theme,
# and keeps both files through a firmware upgrade.
set -e
URL=https://mindwolf80.github.io/luci-theme-aether
KEY=/etc/apk/keys/aether-feed.pem
LIST=/etc/apk/repositories.d/customfeeds.list

command -v apk >/dev/null || { echo "This needs OpenWrt 25.12 or newer (apk)." >&2; exit 1; }

wget -q -O "$KEY.new" "$URL/aether-feed.pem"
grep -q 'BEGIN PUBLIC KEY' "$KEY.new" || { rm -f "$KEY.new"; echo "Could not download the key." >&2; exit 1; }
mv "$KEY.new" "$KEY"

touch "$LIST"
grep -qxF "$URL/packages.adb" "$LIST" || echo "$URL/packages.adb" >> "$LIST"
for f in "$KEY" "$LIST"; do
	grep -qxF "$f" /etc/sysupgrade.conf 2>/dev/null || echo "$f" >> /etc/sysupgrade.conf
done

apk update
apk add luci-theme-aether
echo "Done. Pick Aether under System > System > Language and Style."
