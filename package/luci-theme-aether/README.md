# luci-theme-aether

Sidebar theme for LuCI on OpenWrt 25.12, dark or light, with live, animated pages. Every
value shown is read from the router.

![Overview page with live network map, ports, Wi-Fi signal and speed gauge](screenshots/aether-overview.gif)

![Switching from dark to light mode](screenshots/aether-light.gif)

![Moving and hiding Overview tiles](screenshots/aether-layout.gif)

<details open>
<summary>Realtime graphs</summary>

![Bandwidth](screenshots/aether-bandwidth.gif)

![Wireless, with the suggested channel](screenshots/aether-wireless.gif)

![Temperature](screenshots/aether-temperature.gif)

</details>

Recorded with demo data. The real pages run smoother than these GIFs.

## What it changes

- **Overview**: summary cards, ports, Wi-Fi signal and airtime, an internet
  speed gauge, temperatures, and a live network map. Click anything on the map
  (the internet, the router, a port, a Wi-Fi radio or network, a device) to see
  its details. The map replaces the stock Wireless, Network and DHCP Leases
  boxes. Temperatures are judged against each chip's own limits, so a port
  chip that always runs at 60 °C shows as normal (green), not as a warning.
- **Your layout**: the Edit layout button in the top bar lets you move and hide
  the Overview tiles. Each browser keeps its own layout.
- **Status > Realtime Graphs**: load, bandwidth, wireless, connections and
  temperature as moving ribbon graphs.
- **Status > Channel Analysis**: a suggested channel above the scan, with the
  reason for it.
- **Network > SQM QoS**: if SQM is installed and running cake, a live panel
  above its settings shows each direction: current speed against the limit
  you set, and for each traffic class how long packets wait, plus drops and
  ECN marks as they happen. It only reads; the settings below work as before.
- **System > Scheduled Tasks**: add, change, pause and remove cron jobs in plain
  words. The crontab can still be edited as text.
- **VPN**: if the router has a VPN (WireGuard, OpenVPN, Tailscale, ZeroTier
  and others), a VPN tile shows each tunnel, whether it is connected, and its
  live traffic. For WireGuard it also shows the peer and the last handshake,
  which needs `luci-proto-wireguard` (most WireGuard setups already have it).
  No VPN, no tile.
- **Dark and light**: switch with the button beside Quick jump. Each browser
  remembers its own choice, and dark is the default.
- Every other page is stock LuCI, restyled. Ctrl+K jumps to any page.

The theme only changes settings in two places, and only when you click:
Scheduled Tasks (saves your cron jobs) and the Reserve button on the map
(reserves a device's address, applied with Save & Apply like anywhere else in
LuCI). With another theme active, the stock pages load instead.

See the [changelog](CHANGELOG.md) for what each version added.

## Install

### From the feed (recommended)

On the router:

    wget -O /tmp/aether.sh https://mindwolf80.github.io/luci-theme-aether/setup.sh
    sh /tmp/aether.sh

[setup.sh](feed/setup.sh) adds the feed and its public key, installs the theme,
and keeps both files through a firmware upgrade. To update later:

    apk update && apk upgrade luci-theme-aether

For Spanish, Polish or Chinese, also add the language package:

    apk add luci-i18n-aether-es        # Spanish
    apk add luci-i18n-aether-pl        # Polish
    apk add luci-i18n-aether-zh-cn     # Simplified Chinese

A firmware upgrade removes added packages. The feed stays, so
`apk update && apk add luci-theme-aether` puts the theme back.

To remove the feed, delete its line from
`/etc/apk/repositories.d/customfeeds.list`, the key
`/etc/apk/keys/aether-feed.pem`, and both paths from `/etc/sysupgrade.conf`.

### By hand

Download `luci-theme-aether-*.apk` and `sha256sums` from the Releases page
(plus the `luci-i18n-aether-*` file for your language, if not English), check
them, then copy the package over:

    sha256sum -c sha256sums
    scp -O luci-theme-aether-*.apk root@192.168.1.1:/tmp/
    ssh root@192.168.1.1 'apk add --allow-untrusted /tmp/luci-theme-aether-*.apk'

### Select it

Installing only registers the theme. Select it under System > System >
Language and Style, or:

    uci set luci.main.mediaurlbase=/luci-static/aether && uci commit luci

Then log out, log in again and reload with Ctrl+Shift+R. To go back, set it to
`/luci-static/bootstrap`. Removing the package does that by itself.

## Build

Needs an OpenWrt 25.12 SDK with the LuCI feed installed. The packages land in
`dist/`.

    SDK=/path/to/sdk ./build.sh

## Languages

English, Spanish, Polish and Simplified Chinese. Translations use LuCI's standard
`po/<language>/aether.po` layout and build as separate `luci-i18n-aether-*`
packages. The theme follows LuCI's language, so a translation also needs LuCI's
own language pack (for example `luci-i18n-base-zh-cn` for Simplified Chinese).
To add a language, copy `po/templates/aether.pot` to your language directory
and translate the `msgstr` lines. `build.sh` picks it up.

## Tested on

GL.iNet Flint 2 (GL-MT6000), OpenWrt 25.12.6. A user also runs 0.5.0 on a Linksys
WRT1900AC v2. The package is `noarch`.

## Thanks

graysky2 and ntbowen for their pull requests, and everyone on the
[OpenWrt forum thread](https://forum.openwrt.org/t/256435) for testing and ideas.

## License

Apache-2.0. `base.css` and `mobile.css` come from luci-theme-bootstrap,
Copyright (C) 2008-2014 The LuCI Team. Aether's own rules are in `aether.css`.
