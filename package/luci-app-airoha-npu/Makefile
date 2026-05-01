# This is free software, licensed under the Apache License, Version 2.0 .

include $(TOPDIR)/rules.mk

# 包名不能靠目录名推导。luci.mk 里是 LUCI_NAME?=$(notdir ${CURDIR})、
# PKG_NAME?=$(LUCI_NAME)：本仓库被当 feed 拉下来时目录名是 feed 名，
# 推导出的包名就和 .config 里的 CONFIG_PACKAGE_luci-app-airoha-npu 对不上，
# 编出来固件里没有这个包。
LUCI_NAME:=luci-app-airoha-npu

PKG_VERSION:=1.4.0
PKG_RELEASE:=1

PKG_LICENSE:=Apache-2.0
PKG_LICENSE_FILES:=LICENSE

LUCI_TITLE:=LuCI Airoha SoC Status (NPU, CPU, Frame Engine)
LUCI_MAINTAINER:=Enceka <enceka@yeah.net>
LUCI_URL:=https://github.com/Enceka/luci-app-airoha-npu
LUCI_DESCRIPTION:=Status page for Airoha EN7581 and AN7583 SoCs: NPU state and \
	reserved memory, the Frame Engine port counters and PSE queues, the PPE \
	flow offload table, plus CPU frequency, governor, temperature and direct \
	PLL overclock. Governor and frequency limits are saved in /etc/config/cpufreq \
	and re-applied at boot. The Frame Engine section and the overclock control \
	need the busybox devmem applet (CONFIG_BUSYBOX_CONFIG_DEVMEM=y), which is off \
	in a default build; without it the rest of the page still works. The PPE \
	table needs CONFIG_KERNEL_DEBUG_FS.
LUCI_DEPENDS:=+luci-base +jsonfilter @TARGET_airoha

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
