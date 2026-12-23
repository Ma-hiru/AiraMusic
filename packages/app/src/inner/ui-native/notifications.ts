// 服务启动与 renderer 偏好同步没有固定顺序。未连接时只缓存偏好，
// 就绪后立即补发。断开时撤销接管，macOS 继续使用原有系统通知。
let enabled = false;
let connected: undefined | ((enabled: boolean) => void);
export function connectNotifications(onChange: (enabled: boolean) => void) {
  connected = onChange;
  onChange(enabled);
}
export function disconnectNotifications() {
  connected?.(false);
  connected = undefined;
}
export function setNativeNotifications(value: boolean) {
  enabled = value;
  connected?.(value);
}
