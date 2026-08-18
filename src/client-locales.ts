/** Browser-home copy for the metadata-only Media Guard status row. */

export const NS = "mediaGuard";

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  "status.waiting": "媒体守卫等待首个请求",
  "status.unavailable": "媒体守卫状态不可用",
  "status.safe": "媒体安全",
  "status.nearLimit": "媒体接近上限",
  "status.overLimit": "媒体超过上限",
  "status.imagesKept": "{kept}/{total} 张图片已保留",
  "status.size": "{after}/{budget}",
  "status.compressed": "已压缩 {count} 张",
  "status.externalized": "已外置 {count} 张",
  "status.deduplicated": "已去重 {count} 张",
  "status.inputOverLimit": "输入超过上限",
  "status.aria": "媒体守卫请求状态",
} satisfies Record<string, string>;

export type MediaGuardKey = keyof typeof zh;

/** English dictionary, checked complete against the zh key set. */
export const en = {
  "status.waiting": "media guard waiting",
  "status.unavailable": "media guard unavailable",
  "status.safe": "media safe now",
  "status.nearLimit": "media near limit now",
  "status.overLimit": "media over limit now",
  "status.imagesKept": "{kept}/{total} images kept",
  "status.size": "{after}/{budget}",
  "status.compressed": "{count} compressed",
  "status.externalized": "{count} externalized",
  "status.deduplicated": "{count} deduplicated",
  "status.inputOverLimit": "input over limit",
  "status.aria": "Media Guard request status",
} satisfies Record<MediaGuardKey, string>;
