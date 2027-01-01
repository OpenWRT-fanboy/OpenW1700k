# Changelog

0.5.0-r2 is the first public release. The versions before it were development
builds, all from 17 December 2026.

## 0.6.9

- Fiber SFP ports are drawn as fiber in the Ports tile, with an SC or LC plug
  depending on the module. Copper modules keep the copper jack. Hover a port to
  see the module and connector. Reading the module needs the ethtool package;
  without it, ports named sfp still get the fiber look. By Payti (#11).
- New Interfaces tile for the Overview, off by default: live traffic for the
  LTE, VPN, USB, VLAN or other interfaces you pick. Turn it on from Edit layout
  with "+ Interfaces". By Payti (#14).

## 0.6.8

- The suggested channel moved from Realtime Graphs > Wireless to
  Status > Channel Analysis, next to the scan it goes with. The Wireless graphs
  no longer scan for other networks in the background.
- The network map stays put when a bonded or teamed machine shows up on more
  than one port, or a link drops for a second or two. A wired device keeps its
  place until it has been gone from there for 30 seconds, a port for 15. The
  device's details list the other ports it was seen on. Reported by oldRaven.

## 0.6.7

- Temperature graphs on the Overview: the Temperatures tile now draws each
  sensor's history, together in one graph or separately, over 3 minutes to 3
  hours. Click "Hide graphs" if you don't want them; your choice is
  remembered. By Payti (#15).

## 0.6.6

- Internet speed and totals are now right when the WAN runs on a VLAN or PPPoE
  with hardware offloading, where they used to sit near zero. By Payti (#10).
- With two internet connections, the Overview follows the one in use: it skips
  a link that is down and prefers the lowest metric, or asks mwan3 if you have
  it. By Payti (#10).
- Older routers with a swconfig switch (such as the GL-MT300N-V2): the Ports
  tile shows the real state of each jack instead of always connected, and
  their wired devices now appear on the network map. By roblad (#17), who also
  reported both (#16, #18).
- Fiber (SFP) modules get a proper name on the temperature displays instead of
  just "temperature". By Payti (#13).
- New Polish translation: `luci-i18n-aether-pl`. By Payti (#12).
- Simplified Chinese translation completed. By ntbowen (#9).
- The package feed now works with owut and Attended Sysupgrade. Reported by
  roblad.

## 0.6.5

- Live queues on the SQM QoS page. With SQM running cake, a panel above the
  settings shows upload and download: current speed against your limit, and
  per traffic class the delay, drops and ECN marks, updated every second.
  When SQM is off it says so. The Overview is unchanged.

## 0.6.4

- New VPN tile on the Overview. It only appears when the router has a VPN, and
  shows each tunnel, whether it is connected, and its live traffic. WireGuard
  also shows the peer and the last handshake. The Internet box on the map
  lists them too. Requested by Bobcat on the forum.
- Temperatures are now judged against each chip's own limits instead of one
  scale for everything: green is normal, amber is warm, red is near the
  chip's limit. Hover a sensor on the Overview to see its numbers.

## 0.6.3

- The network map now shows everything the old Wireless, Network and DHCP
  Leases boxes did, so those boxes are gone. Click anything on the map for its
  details. Ports with many devices show "+N more"; click it for the full list.
- Devices with a reserved address get a small pin. A device without one has a
  Reserve button.
- New map layout: one column per Wi-Fi radio, wired ports beside the router.
  By graysky2 (#6).
- Simplified Chinese translation, and long text no longer spills out of the
  cards. Translations are now separate packages: Spanish users need
  `luci-i18n-aether-es`. By ntbowen (#1).

## 0.6.2

- Scheduled Tasks: lines the page cannot read (PATH=, a 7 for Sunday) are now
  listed instead of hidden, since crond may still run them. By graysky2 (#4).
- Connections: a host named constructor or __proto__ no longer breaks the
  Most connections list. By graysky2 (#3).
- Wi-Fi tile: client dots are colored by band; the zones already show signal.
  By graysky2 (#7).
- Feed: release apks missing from sha256sums are refused. By graysky2 (#2).
- README: check sha256sums before a manual install. By graysky2 (#5).

## 0.6.1

- Connections: Addresses view now shows IP addresses; names only in Names view.
  Reported by otnert.

## 0.6.0

- Overview tiles can be moved and hidden. The Edit layout button in the top bar
  turns it on: drag a tile by its name, or use its arrows. Rows fill the page
  in any order. Each browser keeps its own layout, and Reset brings back the
  default.

## 0.5.3

- Network map: a device's details now link to LuCI's DHCP page, where it can be
  given a fixed address and a name.

## 0.5.2

- Wi-Fi signal tile: device names move aside for each other instead of
  overlapping.
- Overview: the speed gauge and details stay in view while you scroll past a
  tall network map.
- Realtime Graphs > Wireless: one device card per radio, with the count for each
  Wi-Fi name listed in it.
- Realtime Graphs: Pause holds the graph still. Before, it kept stepping with
  each new reading. It no longer pauses the Overview's animations as well.
- Ports: the lights follow the common layout. Green is link and blinks with
  traffic, orange is lit from gigabit up.

## 0.5.1

- Light mode. The button beside Quick jump switches between dark and light, and
  each browser remembers its own choice. Dark is still the default.
- The theme's own text can be translated. Spanish is included and shows when
  LuCI is in Spanish.
- Wi-Fi signal tile: one line per radio, so a router with several Wi-Fi names no
  longer repeats the same channel. Airtime on Realtime Graphs > Wireless is also
  shown once per radio.

## 0.5.0-r2

- First public release. Same features as 0.5.0, with the package's maintainer
  and project links filled in.

## 0.5.0

- Scheduled Tasks helper: add, change, pause and remove cron jobs in plain
  words, with the crontab still editable as text.

## 0.4.2

- Suggested channel on Realtime Graphs > Wireless.
- Info notes that explain signal, airtime, channels and radar (DFS).

## 0.4.1

- Temperature page reduced to a single graph with each sensor's name, low and
  high.

## 0.4.0

- All five Realtime Graphs pages rebuilt as moving ribbon graphs.
- Celsius/Fahrenheit switch and plain sensor names.
- Animated ports on the Overview.

## 0.3.1

- Internet details and speed gauge combined into one tile.
- Wi-Fi signal tile added.

## 0.3.0

- Network map showing each device, with click to inspect.
- Arc speed gauge.

## 0.2.1

- Fixed file permissions that stopped the stylesheet from loading in 0.2.0.

## 0.2.0

- WAN graph redrawn as ribbons on a fixed scale.
- Traffic dots also run when the desktop asks for reduced motion, with a Pause
  button to stop them.

## 0.1.1

- Fixed missing traffic dots and CPU temperature.

## 0.1.0

- First build: every LuCI page restyled, with a live Overview and traffic map.
