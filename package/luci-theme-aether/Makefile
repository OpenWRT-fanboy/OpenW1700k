#
# Aether theme for LuCI. Form and table foundation derived from
# luci-theme-bootstrap, Copyright (C) 2008-2014 The LuCI Team.
#
# This is free software, licensed under the Apache License, Version 2.0 .
#

include $(TOPDIR)/rules.mk

LUCI_TITLE:=Aether Theme (dark and light, sidebar, live overview)
LUCI_DEPENDS:=+luci-base +rpcd-mod-ucode +ucode-mod-rtnl
LUCI_PKGARCH:=all
LUCI_MAINTAINER:=mindwolf80 <175895365+mindwolf80@users.noreply.github.com>
LUCI_URL:=https://github.com/mindwolf80/luci-theme-aether

PKG_VERSION:=0.6.9
PKG_RELEASE:=1
PKG_PO_VERSION:=$(PKG_VERSION)-r$(PKG_RELEASE)
PKG_LICENSE:=Apache-2.0

# csstidy breaks modern CSS (calc, :has) and jsmin breaks template literals,
# so ship both as written.
LUCI_MINIFY_CSS:=0
LUCI_MINIFY_JS:=0

define Package/luci-theme-aether/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	[ "$$(uci -q get luci.main.mediaurlbase)" = "/luci-static/aether" ] && \
		uci set luci.main.mediaurlbase=/luci-static/bootstrap
	uci -q delete luci.themes.Aether
	uci commit luci
}
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
