import {
  parsePublicWebURL,
  type WebHostLookup,
  isBlockedWebAddress,
  canRequestPublicWebURL,
  resolvePublicWebHostname
} from "@mahiru/app/lib/web-url-safety";

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  networkInterfaces: vi.fn()
}));
vi.mock("node:dns/promises", () => ({ lookup: mocks.lookup }));
vi.mock("node:os", () => ({ networkInterfaces: mocks.networkInterfaces }));

describe("agent web URL safety", () => {
  beforeEach(() => {
    mocks.lookup.mockReset().mockResolvedValue([{ family: 4, address: "93.184.216.34" }]);
    mocks.networkInterfaces.mockReset().mockReturnValue({});
  });
  it.each([
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255"
  ])("blocks private or reserved IPv4 %s", (address) => {
    expect(isBlockedWebAddress(address)).toBe(true);
  });

  it.each([
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:8.8.8.8",
    "64:ff9b::7f00:1",
    "2001:db8::1",
    "2002:7f00:1::",
    "fc00::1",
    "fe80::1",
    "ff02::1"
  ])("blocks private, mapped, transition, or reserved IPv6 %s", (address) => {
    expect(isBlockedWebAddress(address)).toBe(true);
  });

  it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "2001:4860:4860::8888"])(
    "allows globally routable address %s",
    (address) => {
      expect(isBlockedWebAddress(address)).toBe(false);
    }
  );

  it("fails closed for DNS errors and empty answers", async () => {
    const rejects: WebHostLookup = async () => {
      throw new Error("dns unavailable");
    };
    const empty: WebHostLookup = async () => [];

    await expect(resolvePublicWebHostname("example.com", rejects)).rejects.toThrow();
    await expect(resolvePublicWebHostname("example.com", empty)).rejects.toThrow();
  });

  it("rejects a hostname when any DNS answer is private", async () => {
    const mixed: WebHostLookup = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 }
    ];
    await expect(resolvePublicWebHostname("example.com", mixed)).resolves.toEqual([]);
  });

  it("returns the exact validated endpoint that a transport can pin", async () => {
    const publicLookup: WebHostLookup = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 }
    ];

    await expect(resolvePublicWebHostname("example.com", publicLookup)).resolves.toEqual([
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 }
    ]);
  });

  it.each([
    "file:///etc/passwd",
    "http://user:pass@example.com",
    "http://localhost/",
    "http://0x7f000001/",
    "http://2130706433/"
  ])("rejects unsafe URL form %s", (url) => {
    expect(canRequestPublicWebURL(url)).toBe(false);
  });
});

describe("本机地址和请求协议", () => {
  beforeEach(() => {
    mocks.lookup.mockReset().mockResolvedValue([{ family: 4, address: "93.184.216.34" }]);
    mocks.networkInterfaces.mockReset().mockReturnValue({
      en0: [
        { address: "8.8.4.4", family: "IPv4" },
        { address: "2606:4700:4700::1234", family: "IPv6" }
      ]
    });
  });

  it.each(["8.8.4.4", "2606:4700:4700:0:0:0:1234"])(
    "拒绝本机网卡绑定的公网地址 %s",
    async (address) => {
      expect(isBlockedWebAddress(address)).toBe(true);
      mocks.lookup.mockResolvedValue([{ family: address.includes(":") ? 6 : 4, address }]);
      await expect(resolvePublicWebHostname("self.example")).resolves.toEqual([]);
    }
  );

  it("每次读取当前网卡地址而不是缓存启动时快照", () => {
    expect(parsePublicWebURL("https://93.184.216.34/")).toBeInstanceOf(URL);
    mocks.networkInterfaces.mockReturnValue({ en0: [{ address: "93.184.216.34" }] });
    expect(() => parsePublicWebURL("https://93.184.216.34/")).toThrow("不允许访问");
  });

  it("DNS 的任一结果为本机公网地址时拒绝整个目标", async () => {
    mocks.lookup.mockResolvedValue([
      { family: 4, address: "93.184.216.34" },
      { family: 4, address: "8.8.4.4" }
    ]);
    await expect(resolvePublicWebHostname("self.example")).resolves.toEqual([]);
    expect(mocks.lookup).toHaveBeenCalledWith("self.example", { all: true, verbatim: true });
  });

  it("只允许会话内部使用精确的 about:blank，不作为用户导航地址", () => {
    expect(() => parsePublicWebURL("about:blank")).toThrow();
    expect(canRequestPublicWebURL("about:blank")).toBe(true);
    for (const url of [
      "about:blank#x",
      "data:text/html,hello",
      "file:///tmp/test",
      "ws://example.com/"
    ])
      expect(canRequestPublicWebURL(url)).toBe(false);
    expect(mocks.lookup).not.toHaveBeenCalled();
  });

  it("DNS 返回无效 IP 或地址族不符时拒绝目标", async () => {
    for (const result of [
      { family: 4, address: "::1" },
      { family: 6, address: "invalid" }
    ]) {
      mocks.lookup.mockResolvedValue([result]);
      await expect(resolvePublicWebHostname("example.com")).resolves.toEqual([]);
    }
  });
});

describe("VPN 解析", () => {
  beforeEach(() => mocks.networkInterfaces.mockReturnValue({}));
  const fake = { family: 4, address: "198.18.0.42" };
  it("直接使用系统返回的占位地址，兼容混合 IPv6 记录", async () => {
    const ipv6 = { family: 6, address: "2606:4700:4700::1111" };
    for (const answers of [[fake], [fake, ipv6], [ipv6]]) {
      const lookup = vi.fn().mockResolvedValue(answers);
      await expect(resolvePublicWebHostname("www.example.com", lookup)).resolves.toEqual(answers);
      expect(lookup).toHaveBeenCalledOnce();
    }
  });
  it("例外只适用于 DNS 返回的代理网段，不包含字面量、本机网卡和相邻保留地址", async () => {
    const host = "vpn.example.com";
    const last = { family: 4, address: "198.19.255.255" };
    await expect(resolvePublicWebHostname(host, async () => [last])).resolves.toEqual([last]);
    await expect(resolvePublicWebHostname(fake.address)).resolves.toEqual([]);
    await expect(
      resolvePublicWebHostname(host, async () => [{ family: 4, address: "198.51.100.1" }])
    ).resolves.toEqual([]);
    mocks.networkInterfaces.mockReturnValue({ tun0: [fake] });
    await expect(resolvePublicWebHostname(host, async () => [fake])).resolves.toEqual([]);
  });
  it("混合记录包含回环地址时仍然拒绝", async () => {
    await expect(
      resolvePublicWebHostname("www.example.com", async () => [fake, { family: 6, address: "::1" }])
    ).resolves.toEqual([]);
  });
});
