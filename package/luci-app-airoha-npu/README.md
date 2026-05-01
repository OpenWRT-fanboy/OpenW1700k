# luci-app-airoha-npu

面向 Airoha **AN7581（EN7581）/ AN7583** 平台的独立维护 LuCI 实时状态与硬件卸载驾驶舱。

本仓库在早期开源实现基础上独立演进，不再跟随上游裁剪路线；通过 Device Tree 与 sysfs 自动发现板卡硬件拓扑，同时兼容**纯有线设备**（如 Nokia XG-040G-MD）与**带无线 / PON / 多网口设备**（如 FiberHome HG5585F-CT/CU、H3C HM2004-DU、ZN515XG-D 等）。

---

## 核心特性

### 1. CPU 频率与直接 PLL 超频
- 显示当前频率、PLL 实测频率、CPU 核心数与 SoC 温度（优先匹配 `cpu-die` 传感器）。
- 支持切换调频策略（`governor`）与最低/最高频率（含 boost 频点），自动写入 `/etc/config/cpufreq` 并由 `/etc/init.d/airoha-npu` 开机恢复。
- 支持 AN7581 / AN7583 分平台直接写 PLL 超频（默认 500–1600 MHz，超过 1400 MHz 二次确认）；写入前对 7 个时钟/PLL 寄存器做完整快照，任一步失败或回读异常立即回滚并恢复原 governor。超频值不落盘，重启自动恢复默认频率。

### 2. NPU 与保留内存状态
- 自动识别 NPU 驱动设备、运行状态、核心数（`airoha-npu-wdt` 中断）与时钟频率。
- 自动从 DTS `firmware-name` 识别 NPU 固件：支持标准 TLB 版本提取，也支持 MT7916 98K RX 固件（`airoha,npu-mt7916-rx`）显示文件名、大小与短 SHA-256。
- 直接解析 `/proc/device-tree/reserved-memory` 获取 NPU 与 QDMA 保留内存及 QDMA 池档位（`2K / 4K / 8K / 16K`），不受 `dmesg` 环形缓冲覆盖影响。
- 检测并展示同 BSS 无线直通卸载（`intra_flows`）状态、已安装流数与 UDP 计数。

### 3. 实时转发驾驶舱与双模式拓扑
- **4 项核心 KPI**：实时总吞吐 / 硬件卸载率、PPE 已绑定流数（IPv4 / IPv6 / 同 BSS）、PSE 与 QDMA0 SRAM 缓冲水位（含硬件 `WRED` 状态与 P7 队列状态）、CPU 软中断占比与丢包统计。
- **双模式实时转发通路图**（纯 SVG CSS GPU 流动动画，无 60fps JS 逐帧负担）：
  - **终端流量走向（默认）**：直观呈现 `外网 WAN / 内网直通 ⇄ PPE 硬件快车道 / Wi-Fi WED + NPU / CPU 慢车道 ⇄ 各在线终端`，点击任意终端可单独高亮其完整转发路径。
  - **芯片端口视图**：动态呈现当前板卡启用的 `GDM1–GDM4 ⇄ PPE / PSE+QDMA0 / NPU ⇄ CDM1 / CPU / CDM2` 实时计数与速率。
- **60 点实时趋势图**：支持切换 `吞吐 (Mbps)` / `包速率 (Kpps)` / `缓冲水位 (%)`，仅在每次轮询返回数据时重绘。

### 4. CDM4 / WDMA 多频无线与 PSE 队列矩阵
- **CDM4 / WDMA（P7）**：显示 P7 队列深度（`IQ / OQ`）与真实停滞检测（`IQ >= 120 && OQ == 0`，避免将 NPU 正常回收帧误报为丢包）。
- **多频无线自动适配**：检测到活跃 AP 射频时，在 `CDM4 / WDMA` 下自动并排展示 `2.4 GHz` / `5 GHz`（及 `6 GHz`）子卡，包含信道、频宽、发射功率、终端数、实时重传率与健康状态；纯有线板卡自动隐藏无线子卡。
- **PSE 端口队列热力矩阵**：实时监控 `P0–P9` 队列深度与 `0x1fb50120+` 真实丢包计数，拥塞或丢包时高亮提示。

### 5. 终端实时流量与 PPE 硬件流明细
- **终端实时流量**：零内核数据面开销聚合 `/tmp/dhcp.leases`、`ip neigh`、`bridge fdb`、`iw station dump` 与 `ppe_entries`，实时展示每台在线终端的接入方式（如 `2.5G lan1`、`5G Wi-Fi · -52 dBm`）、加速通路、实时下行/上行速率及 `BND` 流数；点击任意终端可一键下钻筛选该设备的 PPE 流明细。
- **PPE 硬件流明细**：`BND` 优先排序并按单流实时速率（`Δbytes / Δt`）排行，支持按类型（全部 / IPv4 / IPv6 / 同 BSS）、`仅 BND` 和关键字筛选；自动按 RFC 5952 压缩 IPv6 五元组，并结合 `smac_id` 与 `ip -6 neigh` 邻居表反查还原 IPv6 源 MAC 及 `PPPoE #` 标记。

### 6. 低开销与跨主题/移动端适配
- **静态元数据缓存**：开机不变的 DT 拓扑、NPU 固件哈希与保留内存信息首次采集后缓存于 `/tmp/.airoha_npu_static.cache`，避免重复扫描固件与设备树。
- **按需轮询**：支持 `3s / 5s / 10s` 刷新频率切换与手动暂停；浏览器切到后台或关闭页面后零 RPC、零硬件访问，对转发吞吐无影响。
- **响应式与多主题**：完整适配桌面端与手机端（`< 768px` 自动切换纵向拓扑与堆叠卡片，零横向滚动）；所有 CSS 变量均带显式回退色，兼容 Argon（深/浅色）、Bootstrap 与 Material。

---

## 依赖

- OpenWrt / PonWrt / ImmortalWrt（LuCI 24.10+）
- `@TARGET_airoha`
- `jsonfilter`
- BusyBox `devmem`（`CONFIG_BUSYBOX_CONFIG_DEVMEM=y`）——Frame Engine 寄存器与直接 PLL 超频需要；缺失时页面其余功能仍正常运行
- `CONFIG_KERNEL_DEBUG_FS`——PPE 硬件流表与同 BSS 计数需要
- `iw`（可选）——带无线射频的板卡用于展示 CDM4 2.4G / 5G 子卡与无线终端统计

---

## 安装

### 编译进固件

```sh
git clone https://github.com/Enceka/luci-app-airoha-npu.git package/luci-app-airoha-npu
make menuconfig   # LuCI -> Applications -> luci-app-airoha-npu (+ luci-i18n-airoha-npu-zh-cn)
make package/luci-app-airoha-npu/compile V=s
```

### 手动部署到路由器（调试用）

```sh
scp -O root/usr/libexec/rpcd/luci.airoha_npu root@router:/usr/libexec/rpcd/
scp -O root/usr/share/luci/menu.d/luci-app-airoha-npu.json root@router:/usr/share/luci/menu.d/
scp -O root/usr/share/rpcd/acl.d/luci-app-airoha-npu.json root@router:/usr/share/rpcd/acl.d/
scp -O root/etc/init.d/airoha-npu root@router:/etc/init.d/
scp -O root/etc/uci-defaults/90-airoha-npu root@router:/etc/uci-defaults/
scp -O htdocs/luci-static/resources/view/airoha_npu/status.js root@router:/www/luci-static/resources/view/airoha_npu/

ssh root@router 'chmod +x /usr/libexec/rpcd/luci.airoha_npu /etc/init.d/airoha-npu /etc/uci-defaults/90-airoha-npu && rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache /tmp/.airoha_npu_static.cache && /etc/init.d/airoha-npu enable && /etc/init.d/rpcd restart'
```

`luci.airoha_npu` 必须具备可执行权限，否则 `rpcd` 不会加载该脚本（前端报错 `-32000`）。

---

## 数据来源

| 模块 | 数据来源 | 必需 |
|------|----------|------|
| NPU 状态与固件 | `/sys/bus/platform/drivers/airoha-npu/`、`/proc/device-tree`、`/proc/interrupts` | 是 |
| 保留内存与 QDMA 池 | `/proc/device-tree/reserved-memory/`（回退 `dmesg` / `/proc/iomem`） | 否 |
| CPU 频率与软中断 | `/sys/devices/system/cpu/cpufreq/policy0/`、`/proc/stat` | 是 |
| CPU 温度 | `/sys/class/thermal/thermal_zone*/` | 否 |
| 帧转发引擎与 QDMA0 | `devmem`（`0x1fb50xxx`–`0x1fb55xxx`）+ `/sys/class/net/*/statistics/` | devmem |
| 多频无线与终端 | `iw dev`、`iw dev <iface> station dump` | 可选 |
| 在线终端与映射 | `/tmp/dhcp.leases`、`ip neigh`、`bridge fdb show` | 否 |
| PPE 流表与同 BSS | `/sys/kernel/debug/ppe/{entries,bind,intra_flows}` | debugfs |
| 直接 PLL 超频 | `devmem`（EN7581 / AN7583 PLL 寄存器） | devmem |

---

## RPC 方法

| 方法 | 说明 | 参数 |
|------|------|------|
| `getStatus` | NPU、CPU 频率/温度、保留内存、同 BSS 与 `smac_map`（复用静态缓存） | — |
| `getFrameEngine` | PSE / GDM（含 64 位字节数）/ CDM / QDMA0 WRED、CPU 软中断、WAN、Wi-Fi 频段与终端 | — |
| `getPpeEntries` | PPE 流表（BND 优先，含包/字节数、`smac_id`、PPPoE SID）、`v6_neigh` 与 `clients_meta` | — |
| `setGovernor` | 切换调频策略并写入 `/etc/config/cpufreq` | `governor` |
| `setMinFreq` | 设置最低频率并写入 `/etc/config/cpufreq` | `freq`（kHz） |
| `setMaxFreq` | 设置最高频率并写入 `/etc/config/cpufreq` | `freq`（kHz） |
| `setOverclock` | 直接写入 PLL 频率（带快照回滚，不持久化） | `freq_mhz` |

ACL 仅授予以上 ubus 方法，不向 Web 前端开放 `/dev/mem` 或 `/sys` 文件权限。

---

## 版本历史

### v1.4.0

- **独立演进架构**：从单板裁剪分支转向多板卡自适应驾驶舱，自动兼容有线与无线 Airoha AN7581 / AN7583 设备。
- **后端性能优化与遥测扩展**：
  - 引入 `/tmp/.airoha_npu_static.cache` 静态元数据缓存，显著降低重复轮询开销。
  - 新增 DT/sysfs 动态 GDM1–GDM4 端口与 64 位字节统计、DT `reserved-memory`（NPU + QDMA 池档位）解析、MT7916 98K 固件短哈希、QDMA0 SRAM/WRED 与同 BSS 无线直通统计。
  - 修正 QDMA0 `LMGR_INIT_CFG` 低 16 位解析与 `0x1fb50120+` 真实 PSE 丢包偏移，排除 P7 回收帧误报并新增 `IQ >= 120 && OQ == 0` 停滞检测。
  - 新增 `/proc/stat` 软中断统计、自动 WAN 口识别、`iw dev` 多频无线子卡与终端统计、`ip -6 neigh` 邻居表反查及 `/tmp/dhcp.leases` / `bridge fdb` 客户端元数据。
- **实时驾驶舱 UI 重构**：
  - 顶部保留 CPU 频率/超频与 NPU 状态，新增 `3s / 5s / 10s` 轮询切换、4 项核心 KPI、双模式实时转发通路图（终端流量走向 / 芯片端口视图，纯 SVG GPU 流动动画）、60 点实时趋势图、`CDM4 / WDMA` 多频无线子卡与 9 格 PSE 热力矩阵。
  - 新增「终端实时流量」与「PPE 硬件流明细」双视图（含单流实时速率、RFC 5952 IPv6 压缩、MAC 还原与点击下钻），全量适配移动端零横向滚动与多主题回退配色。
- **本地化与 CI**：重命名 `.po` 文件为 `airoha-npu.po` 以匹配 OpenWrt `luci.mk`，补齐中/西双语翻译并增加 Shell 语法 CI 检查。

### v1.3.1 及更早版本

- 沿袭并整合早期社区版本（`rchen14b`、`luanmuc`）的 CPU 频率持久化、AN7581/AN7583 双平台 PLL 超频与七寄存器回滚、热区温度匹配、Frame Engine 与基础 PPE 流表能力。

---

## 许可

Apache-2.0，见 [LICENSE](LICENSE)。本项目源自早期社区同名开源项目（`rchen14b`、`luanmuc`），当前由本仓库独立维护并按 Apache-2.0 条款分发。
