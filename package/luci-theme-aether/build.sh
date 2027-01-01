#!/bin/sh
# Build this project's LuCI package with an existing OpenWrt SDK; results in dist/.
set -e
P=$(cd "$(dirname "$0")" && pwd)
NAME=$(basename "$P")
SDK=${SDK:-$HOME/projects/luci-theme-aether/sdk}
LINK=$SDK/package/$NAME
I18N_BASENAME=aether

[ -f "$P/Makefile" ] || { echo "Makefile not found in $P" >&2; exit 1; }
[ -d "$SDK" ] || { echo "OpenWrt SDK not found: $SDK" >&2; exit 1; }

# copied, not linked: the package records where it was built from. Copy only
# the standard LuCI package payload, not the repository documentation, feed
# tooling, screenshots, build artifacts or git metadata.
rm -rf "$LINK"
mkdir -p "$LINK"
cp "$P/Makefile" "$LINK/Makefile"
for d in htdocs luasrc root src ucode po; do
	[ ! -d "$P/$d" ] || cp -r "$P/$d" "$LINK/$d"
done

# File modes go into the package as they are, so normalise the copied payload.
find "$LINK" -type d -exec chmod 755 {} +
find "$LINK" -type f -exec chmod 644 {} +
for d in etc/init.d etc/uci-defaults; do
	[ ! -d "$LINK/root/$d" ] || find "$LINK/root/$d" -type f -exec chmod 755 {} +
done
trap 'rm -rf "$LINK"' EXIT

rm -f "$SDK"/bin/packages/*/base/"$NAME"-*.apk \
	"$SDK"/bin/packages/*/base/luci-i18n-"$I18N_BASENAME"-*.apk

set -- "package/$NAME/clean" "package/$NAME/compile" "CONFIG_PACKAGE_$NAME=m"
for langdir in "$P"/po/*; do
	[ -d "$langdir" ] || continue
	lang=${langdir##*/}
	[ "$lang" != templates ] || continue
	case "$lang" in
		bn_BD) lc=bn ;;
		nb_NO) lc=no ;;
		pt_BR) lc=pt-br ;;
		zh_Hans) lc=zh-cn ;;
		zh_Hant) lc=zh-tw ;;
		*) lc=$lang ;;
	esac
	set -- "$@" "CONFIG_PACKAGE_luci-i18n-$I18N_BASENAME-$lc=m"
done

make -C "$SDK" prepare-tmpinfo > "$P/build.log" 2>&1
make -C "$SDK" "$@" V=s >> "$P/build.log" 2>&1
mkdir -p "$P/dist"
rm -f "$P"/dist/*.apk

set --
for apk in "$SDK"/bin/packages/*/base/"$NAME"-*.apk \
	"$SDK"/bin/packages/*/base/luci-i18n-"$I18N_BASENAME"-*.apk; do
	[ -e "$apk" ] || continue
	set -- "$@" "$apk"
done
[ "$#" -gt 0 ] || { echo "no package built" >&2; exit 1; }
cp "$@" "$P/dist/"

# refuse a package with anything the web server could not read
if "$SDK/staging_dir/host/bin/apk" adbdump "$P"/dist/*.apk | grep -E 'mode: 0' | grep -vE 'mode: 0(644|755)'; then
	echo "bad file mode in package" >&2
	exit 1
fi
(cd "$P/dist" && sha256sum *.apk | tee sha256sums)
