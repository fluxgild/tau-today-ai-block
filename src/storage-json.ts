import type { JsonValue } from "@tau/plugins";

/**
 * storage 只接受 JsonValue。写入的都是纯 JSON 数据（字符串、数字、布尔与数组），
 * 这里做一次序列化往返，既满足类型，也顺带保证写进去的确实可序列化。
 */
export function toJsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}
