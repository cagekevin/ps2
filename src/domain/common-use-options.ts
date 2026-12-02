/**
 * 本域（设置白名单 / 默认值）以此为准：`src/domain/common-use-options.ts` 的「白名单 + 默认值表 + 读取函数」，页面与命令层不许再写 `?? false` 一类兜底。
 *
 * 【范本】常用页在 `sj_set.json` 里的 18 个键（纯函数，零 IO）
 *
 * 新增同类「共用设置文件里的白名单键」照这个结构：白名单 + 投影 + 深合并，三件都在这里。
 *
 * 这 18 个键是**本页唯一允许写的键**：`sj_set.json` 还装着别的页面的设置，
 * 写的时候只能动这里列出的键，其余键（含我们不认识的）必须原样保留。
 *
 * 合并规则：**递归到叶子；数组整体替换；对象逐键合并**。
 * `cyExport` 是嵌套的导出配置，形状由 v2 的子面板自己定，这里不解释其内部字段。
 *
 * **默认值只用于「读出生效值」，绝不写回文件**（`13-常用-V2` §1.3）：
 * 读出时缺键 → 默认值；写回时只写用户真正动过的键（`updateCommonUseOptions` 的补丁语义），
 * 所以不会「替用户决定配置」。
 */

import { isRecord } from '../types/guards';
import { failWithDetail, ok, type Result } from '../types/result';
import { MSG } from '../types/messages';

/** 18 个键：`cyShowName` 是命名抽屉开合的开关，其余 17 个是常用页设置 */
export const COMMON_USE_SETTING_KEYS = [
  'cyAutoFillColor',
  'cyClipMaskAutoEmbed',
  'cyDeleteNext',
  'cyDragInAutoEmbed',
  'cyExport',
  'cyShowBatch',
  'cyShowCompress',
  'cyShowSetFolder',
  'cyShowTransformation',
  'cyShowZoom',
  'cyImportToLinkObject',
  'cyShowName',
  'cyLinkObject',
  'cyOpenDranInToLinkObject',
  'cyOptimizeAll',
  'cyOptimizeDeleteAllEmpty',
  'cyOptimizeDeleteAllHide',
  'cyPasetImageAutoEmbed'
] as const;

export type CommonUseSettingKey = (typeof COMMON_USE_SETTING_KEYS)[number];

/* ---------------- 默认值（唯一出处） ----------------
   取值来源 `app.v4.js:65780-65812`。**命令层与面板都不许再各写一份 `?? false` / `?? -1`**：
   缺键与「用户选了默认值」在这里被区分开（缺键由 `missingOptionKeys` 报出，见 `store/common-use`）。 */

/** 布尔键（其余是 `cyExport` 整块与 `cyLinkObject` 数值） */
export const COMMON_USE_BOOLEAN_KEYS = [
  'cyAutoFillColor',
  'cyClipMaskAutoEmbed',
  'cyDeleteNext',
  'cyDragInAutoEmbed',
  'cyImportToLinkObject',
  'cyShowName',
  'cyOpenDranInToLinkObject',
  'cyOptimizeAll',
  'cyOptimizeDeleteAllEmpty',
  'cyOptimizeDeleteAllHide',
  'cyPasetImageAutoEmbed',
  'cyShowBatch',
  'cyShowCompress',
  'cyShowSetFolder',
  'cyShowTransformation',
  'cyShowZoom'
] as const;

export type CommonUseBooleanKey = (typeof COMMON_USE_BOOLEAN_KEYS)[number];

/** 布尔键默认值：显隐键默认开，其余默认关；`cyShowName` 是命名抽屉，默认关 */
export const COMMON_USE_BOOLEAN_DEFAULTS: Record<CommonUseBooleanKey, boolean> = {
  cyAutoFillColor: true,
  cyClipMaskAutoEmbed: false,
  cyDeleteNext: false,
  cyDragInAutoEmbed: false,
  cyImportToLinkObject: false,
  cyShowName: false,
  cyOpenDranInToLinkObject: false,
  cyOptimizeAll: false,
  cyOptimizeDeleteAllEmpty: false,
  cyOptimizeDeleteAllHide: false,
  cyPasetImageAutoEmbed: false,
  cyShowBatch: false,
  cyShowCompress: false,
  cyShowSetFolder: false,
  cyShowTransformation: true,
  cyShowZoom: true
};

/** `cyLinkObject` 的三个合法值：-1 不存链接 / 1 原始路径 / 2 与 PSD 同目录（官方是**数值**不是字符串） */
export const LINK_OBJECT_VALUES = [-1, 1, 2] as const;
export type LinkObjectValue = (typeof LINK_OBJECT_VALUES)[number];
export const LINK_OBJECT_DEFAULT: LinkObjectValue = -1;

/**
 * `cyExport` 的默认整块：官方 11 个字段 + `compress` 的 4 个子键（`:65792-65809`）
 * + 我们自己的 `subdir`（官方没有这个键，见下方注释）。
 */
export const EXPORT_CONFIG_DEFAULTS: Record<string, unknown> = {
  /*
   * `subdir` 是我们的键（官方没有）：用户填的**子目录名**（2026-11-04 语义变更，
   * 原来是 `path` = 绝对路径）。官方那个 `path` 我们不再读 —— 绝对路径由
   * `mm_doc_exportPath` 按 `pathType` 算好再写进 `path`，用户填的值只当一段名字。
   */
  subdir: '',
  /* 勾选后用当前 PSD 工程名作子目录名（我们的键，官方没有）；标记优先于手填的 subdir */
  subdirFromDoc: false,
  pathType: 2,
  name: '',
  ext: 'JPG',
  quality: 100,
  saveType: 1,
  isNumber: true,
  layerName: false,
  png8: false,
  autoOpenFolder: true,
  compress: { width: '', height: '', watermark: '', exportOriginalGraph: false }
};

/** 取一个布尔设置的**生效值**：文件里是布尔就用它，否则用默认值表 */
export function booleanOptionOf(options: CommonUseOptions, key: CommonUseBooleanKey): boolean {
  const value = options[key];
  return typeof value === 'boolean' ? value : COMMON_USE_BOOLEAN_DEFAULTS[key];
}

/** 取 `cyLinkObject` 的生效值：只认 -1 / 1 / 2，其它（含缺键、字符串 `'none'`）一律回默认 */
export function linkObjectOf(options: CommonUseOptions): LinkObjectValue {
  const value = options.cyLinkObject;
  return (LINK_OBJECT_VALUES as readonly unknown[]).includes(value)
    ? (value as LinkObjectValue)
    : LINK_OBJECT_DEFAULT;
}

/**
 * 取 `cyExport` 的生效整块：**默认值 + 文件里的值逐键合并**。
 *
 * 整块交给 jsx（`getKey("cyExport")`）需要补齐缺键，所以这里必须合并；
 * 但补出来的默认值**不写回文件**，用户设置里仍只有他动过的键。
 */
export function exportConfigOf(options: CommonUseOptions): Record<string, unknown> {
  const raw = options.cyExport;
  const merged = mergeCommonUseOptions(EXPORT_CONFIG_DEFAULTS, isRecord(raw) ? raw : {});
  /*
   * `quality` 交给 jsx 前必须是**数字**。
   *
   * 官方在面板里由 `checkQuality` 归一（`app.v4.js:36896`：字符串先剥非数字，再夹 1–100），
   * 所以宿主侧拿到的一直是 number；而文件里可以是 `"80"`（旧版或别的入口写的）。
   * 不归一的话，同一个 `cyExport` 块里只有这一个字段的类型与官方不同 ——
   * 宿主按类型分支时就会走出另一条路。归一放在这里（唯一读配置的地方），调用点不各自转。
   */
  merged.quality = normalizeQuality(merged.quality);
  return merged;
}

/**
 * 导出的**格式子目录**（用户 2026-11-04 定）：PNG 收进 `PNG/`，JPG **不分子目录**
 * （直接落在目标目录，原来那个 `out/` 已取消）。
 *
 * 只认 `cyExport.ext` 的两种官方取值；大小写不敏感，认不出按 JPG 处理（默认档）。
 */
export function exportFormatDirOf(ext: unknown): 'PNG' | '' {
  return String(ext).toUpperCase() === 'PNG' ? 'PNG' : '';
}

/**
 * 用户填的「子目录名」→ 合法的**单段**目录名（空串 = 不分子目录）。
 *
 * 只允许一段：带 `/` `\` `:` 一律拒绝 —— 那是绝对路径 / 多级路径的写法，
 * 拼进基目录会写到用户没指定的地方。首尾斜杠先剥掉（手输 `1200/` 是很自然的手滑，不算错）。
 */
export function parseExportSubdir(value: unknown): Result<string> {
  const raw = typeof value === 'string' ? value.trim().replace(/^[/\\]+|[/\\]+$/g, '') : '';
  if (!raw) return ok('');
  if (raw === '.' || raw === '..' || /[/\\:]/.test(raw)) {
    return failWithDetail('VALIDATION', MSG.common.badSubdir, `subdir:${raw}`);
  }
  return ok(raw);
}

/**
 * 相对基目录的那一段：`1200` + PNG → `1200/PNG`；JPG 或没填名字 → 只剩有的那一段。
 *
 * 拼法只此一处：命令层与 jsx 都不许自己接 `/`。
 */
export function exportRelativeDirOf(subdir: string, ext: unknown): string {
  return [subdir, exportFormatDirOf(ext)].filter(Boolean).join('/');
}

/** 官方 `checkQuality`（`app.v4.js:36896`）：剥非数字 + 夹 1–100，非法值回 100 */
function normalizeQuality(value: unknown): number {
  const digits = typeof value === 'string' ? value.replace(/[^\d]/g, '') : value;
  const num = typeof digits === 'number' ? digits : Number(digits);
  if (!Number.isFinite(num) || num <= 0 || num > 100) return 100;
  return Math.round(num);
}

/** 文件里缺了哪些键（供 store 报「N 项设置缺失，已用默认值」） */
export function missingOptionKeys(options: CommonUseOptions): CommonUseSettingKey[] {
  return COMMON_USE_SETTING_KEYS.filter((key) => typeof options[key] === 'undefined');
}

/** 投影形状：18 个键都在，缺的值为 `undefined`（缺键 ≠ 用户关掉了它） */
export type CommonUseOptions = Record<CommonUseSettingKey, unknown>;

export function isCommonUseSettingKey(key: string): key is CommonUseSettingKey {
  return (COMMON_USE_SETTING_KEYS as readonly string[]).includes(key);
}

/**
 * 从整份 `sj_set.json` 里挑出 18 个键。
 *
 * 缺键给 `undefined` 而**不是 `false`**：显隐类开关判定统一写 `!== false`
 * （默认开），否则「文件里没有这个键」会被读成「用户关掉了」。
 */
export function pickCommonUseOptions(raw: Record<string, unknown>): CommonUseOptions {
  const picked = {} as CommonUseOptions;
  for (const key of COMMON_USE_SETTING_KEYS) picked[key] = raw[key];
  return picked;
}

function mergeValue(base: unknown, patch: unknown): unknown {
  /* 对象逐键合并；数组是对象但必须整体替换（`cyExport.ext` 这种列表不能按下标合并） */
  if (isRecord(patch)) {
    const baseObject = isRecord(base) ? base : {};
    const next: Record<string, unknown> = { ...baseObject };
    for (const [key, value] of Object.entries(patch)) {
      next[key] = mergeValue(baseObject[key], value);
    }
    return next;
  }
  return patch;
}

/**
 * 把 `patch` 合并进整份设置对象，返回**整份**（未知键原样带回）。
 *
 * 返回值要直接写盘，所以必须是整份而不是补丁——只写补丁会把其它页面的键清空。
 */
export function mergeCommonUseOptions(
  base: Record<string, unknown>,
  patch: Record<string, unknown>
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    merged[key] = mergeValue(base[key], value);
  }
  return merged;
}

/** `cyExport.compress` 下允许写的 4 个键（`13-常用-V2` §4.5）；其余二级路径一律拒 */
export const EXPORT_COMPRESS_KEYS = ['width', 'height', 'watermark', 'exportOriginalGraph'] as const;

/** `compress` 的 4 个子键（从常量派生，别在调用方再抄一遍字面量联合） */
export type ExportCompressKey = (typeof EXPORT_COMPRESS_KEYS)[number];

/**
 * 把「点路径 + 值」变成写盘用的嵌套补丁；路径不在白名单就返回 `VALIDATION`。
 *
 * 只允许三种深度：`<键>` / `<键>.<一级子键>` / `cyExport.compress.<4 键>`。
 * 白名单之外的路径必须**落成失败**而不是「拼一个出来试试」：未知键投影时会被忽略，不写进文件。
 */
export function optionPatchOf(path: string, value: unknown): Result<Record<string, unknown>> {
  const [head, child, grandChild, ...rest] = path.split('.');
  if (!head || !isCommonUseSettingKey(head)) {
    return failWithDetail('VALIDATION', MSG.badArgument, path);
  }
  if (rest.length > 0) return failWithDetail('VALIDATION', MSG.badArgument, path);
  if (child === '') return failWithDetail('VALIDATION', MSG.badArgument, path);

  if (grandChild === undefined) {
    return ok(child === undefined ? { [head]: value } : { [head]: { [child]: value } });
  }
  if (head !== 'cyExport' || child !== 'compress') {
    return failWithDetail('VALIDATION', MSG.badArgument, path);
  }
  if (!(EXPORT_COMPRESS_KEYS as readonly string[]).includes(grandChild)) {
    return failWithDetail('VALIDATION', MSG.badArgument, path);
  }
  return ok({ [head]: { compress: { [grandChild]: value } } });
}
