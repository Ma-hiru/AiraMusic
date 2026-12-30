import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { lookup as dnsLookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";

import { WebBrowserError } from "./web-browser-error";

export type WebHostLookup = (
  hostname: string
) => Promise<Array<{ family: number; address: string }>>;

const LocalHostnames = ["localhost", "local", "internal", "lan", "home.arpa"];
const ProxyIPv4 = ipaddr.IPv4.parse("198.18.0.0");
const GlobalIPv6 = ipaddr.IPv6.parse("2000::");

function normalizeWebHostname(hostname: string): string {
  return hostname.trim().replace(/^\[/, "").replace(/\]$/, "").replace(/\.$/, "").toLowerCase();
}

/** 地址解析、保留网段和 IPv4 映射识别由 ipaddr.js 提供。 */
export function isBlockedWebAddress(
  address: string,
  family = isIP(address),
  fromDNS = false
): boolean {
  if (!family || isIP(address) !== family) return true;
  try {
    const parsed = ipaddr.parse(address);
    // VPN 可将域名映射到 198.18.0.0/15，由本机代理负责路由。仅接受系统 DNS
    // 给出的占位地址，URL 中直接写保留 IP 仍拒绝，本机网卡检查也不能跳过。
    const proxy = fromDNS && parsed instanceof ipaddr.IPv4 && parsed.match(ProxyIPv4, 15);
    if (!proxy && parsed.range() !== "unicast") return true;
    if (parsed.kind() === "ipv6" && !(parsed as ipaddr.IPv6).match(GlobalIPv6, 3)) return true;
    const key = parsed.toNormalizedString();
    // 网卡也可能绑定公网 IP，不能仅依赖私网分类。
    return Object.values(networkInterfaces()).some((entries) =>
      entries?.some(
        (entry) => ipaddr.parse(entry.address.split("%", 1)[0]!).toNormalizedString() === key
      )
    );
  } catch {
    return true;
  }
}

function isLocalHost(hostname: string) {
  return (
    !hostname ||
    LocalHostnames.some((local) => hostname === local || hostname.endsWith(`.${local}`))
  );
}

export function parsePublicWebURL(value: URL | string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new WebBrowserError("invalid_input", "网页 URL 无效");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new WebBrowserError("invalid_input", "只允许访问 HTTP 或 HTTPS 网页");
  if (url.username || url.password)
    throw new WebBrowserError("invalid_input", "网页 URL 不允许包含认证信息");
  const hostname = normalizeWebHostname(url.hostname);
  if (isLocalHost(hostname) || (isIP(hostname) !== 0 && isBlockedWebAddress(hostname)))
    throw new WebBrowserError("forbidden", "不允许访问本地、私网或保留地址");
  return url;
}

/** 导航和子请求只检查 URL。域名留给代理建连时解析，不做 DNS 预检。 */
export function canRequestPublicWebURL(value: string): boolean {
  if (value === "about:blank") return true;
  try {
    parsePublicWebURL(value);
    return true;
  } catch {
    return false;
  }
}

/** 只在建连时使用一次系统解析，直接把检查过的地址交给 socket，兼容 VPN 的路由。 */
export async function resolvePublicWebHostname(
  hostname: string,
  lookup: WebHostLookup = (host) => dnsLookup(host, { all: true, verbatim: true })
) {
  const normalized = normalizeWebHostname(hostname);
  if (isLocalHost(normalized)) return [];
  const family = isIP(normalized);
  if (family)
    return isBlockedWebAddress(normalized, family) ? [] : [{ family, address: normalized }];

  const addresses = await lookup(normalized);
  if (!addresses.length) throw new Error("域名解析失败");
  return addresses.some((item) => isBlockedWebAddress(item.address, item.family, true))
    ? []
    : addresses;
}
