/**
 * 导出图片面板（原版 `comexport`，`app.v4.js:36435`）。
 *
 * 11 个 `cyExport` 字段 + `compress` 的 4 个子键，逐条照 `13-常用-V2` §1.1-E / §5.5。
 * 写设置一律 `setOption('cyExport.<字段>')` / `('cyExport.compress.<子键>')`，**面板不读写文件**。
 *
 * 与原版不同的一处（已登记的偏离，别顺手改回去）：
 *   - **A-3 已收口（2026-11-05）**：原来只有 Enter 提交、失焦不提交（官方是 blur）。真机上
 *     「填了目录名不按 Enter 就去点导出」时命令读到的是旧值 —— 因为导出按钮在面板上、
 *     不经过这个抽屉。现在 `TextField` 多了**可选** `onBlur`，本抽屉 6 个文本框全部接上
 *     「失焦即生效」（值没变不写盘），Enter 仍然有效。
 *   - 批量 PSD 的 `>30` 确认：页面先 `listPsdFiles()` 拿数量 → 超阈值才 `useConfirm` →
 *     再调 `exportPsdFiles(files)`。**阈值与判据只有一处**（`domain.needsBatchConfirm`），
 *     命令层不再重复判（那条分支不可达，已删）。
 *
 * PNG 位深**已改回官方形状**（原 A-4 用 `Segment`）：PNG 档与 JPG 档同一个「品质 + 控件」，
 * 只是控件从输入框换成下拉（`SelectBox`，PNG-24 / PNG-8）。
 *
 * 图层名跟随读 `store/app.layerName`（A-1）：`app/layer-watcher` 是全项目唯一图层订阅者，
 * 这里不再订阅事件。
 */

import { useMemo } from 'react';
import { IconPanel, IconPanelGroup, sectionTrigger } from '../../../components/IconPanel';
import { IconButton } from '../../../components/IconButton';
import { Segment } from '../../../components/Segment';
import { SelectBox } from '../../../components/SelectBox';
import { TextField } from '../../../components/TextField';
import { CheckBox } from '../../../components/CheckBox';
import { RadioButton } from '../../../components/RadioButton';
import { Button } from '../../../components/ui';
import { useConfirm } from '../../../components/Confirm/useConfirm';
import {
  exportLayers,
  exportPsdFiles,
  listPsdFiles,
  openDirectory,
  setOption
} from '../../../commands/common-use';
import { openFile } from '../../../core/dialog';
import { needsBatchConfirm } from '../../../domain/common-use';
import { MSG } from '../../../types/messages';
import { exportConfigOf, type ExportCompressKey } from '../../../domain/common-use-options';
import { useDraft } from '../../../hooks/useDraft';
import { useRunCommand } from '../../../hooks/useRunCommand';
import { useToast } from '../../../hooks/useToast';
import { useAppStore } from '../../../store/app';
import { useCommonUseStore } from '../../../store/common-use';
import './panel.css';

/** `cyExport` 里被当作字符串用的键 */
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
/** 布尔键：值由 `exportConfigOf` 补过默认，这里只做收窄 */
const flag = (value: unknown): boolean => value === true;
/** 数值键同上 */
const num = (value: unknown): number => (typeof value === 'number' ? value : 0);

/** 反斜杠（手输路径归一用）。模块级常量：每次输入都 new 一个 RegExp 是白费 */
const BACKSLASH = /\\/g;

/** 品质越界统一置 100（官方 `checkQuality`） */
function clampQuality(text: string): number {
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0 || value > 100) return 100;
  return Math.round(value);
}

export function ExportPanel() {
  const options = useCommonUseStore((state) => state.options);
  const config = useMemo(() => exportConfigOf(options), [options]);
  const layerName = useAppStore((state) => state.layerName);

  const run = useRunCommand();
  const toast = useToast();
  const confirm = useConfirm();

  const compress = useMemo(() => {
    const raw = config.compress;
    return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  }, [config]);

  /*
   * 文本类字段用受控草稿（`hooks/useDraft` 的范本用法）：Enter 提交才落盘（逐键写设置代价太大），
   * 但**源值一变就回填**——原先用 6 个独立 `useState`，别处改了设置后本地草稿永远是旧的。
   * `useDraft` 按内容比较，所以每次渲染重建这个对象不会冲掉用户正在输入的值。
   */
  const fields = useMemo(
    () => ({
      subdir: text(config.subdir),
      name: text(config.name),
      quality: String(num(config.quality)),
      width: text(compress.width),
      height: text(compress.height),
      watermark: text(compress.watermark)
    }),
    [config, compress]
  );
  const { draft, setDraft } = useDraft(Object.values(fields).join('\u0000'), () => fields);
  const setField = (key: keyof typeof fields, value: string): void => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  function write(key: string, value: unknown): void {
    void run(() => setOption(`cyExport.${key}`, value), { spin: false });
  }

  function writeCompress(key: ExportCompressKey, value: unknown): void {
    void run(() => setOption(`cyExport.compress.${key}`, value), { spin: false });
  }

  function pickWatermark(): void {
    const picked = openFile('选择水印文件', ['png', 'jpg', 'jpeg', 'psd']);
    if (!picked) {
      toast.error(MSG.common.cancelPick);
      setField('watermark', '');
      writeCompress('watermark', '');
      return;
    }
    /*
     * 与手输那条同一个归一：`\` → `/`。水印路径也会进 `cy_ExportImage` 的**调度载荷**，
     * 而 `ps_onJsx` 对对象参数只做 `JSON.stringify` 再套单引号、不再转义反斜杠 ——
     * `C:\Users\…` 这种串会让 vendor 的 `JSON.parse` 抛「转换对象失败」并卡住通道。
     */
    const next = picked.replace(BACKSLASH, '/');
    setField('watermark', next);
    writeCompress('watermark', next);
  }

  /**
   * 失焦即生效（官方 blur 语义）：值没变就不写盘 —— Enter 提交后再失焦不会重复写。
   * `transform` 里做归一（去空白 / `\` → `/`），比较与写盘用同一份值，避免「看着一样却再写一次」。
   *
   * 为什么需要：导出按钮在面板上直接调命令、**不经过这个抽屉**，所以「填了目录名/名字
   * 不按 Enter 就直接点导出」时，命令读到的还是旧值（2026-11-05 真机踩到：`subdir` 从没落盘）。
   */
  function commit(
    key: keyof typeof fields,
    transform: (value: string) => string,
    save: (value: string) => void
  ): void {
    const next = transform(draft[key]);
    if (next === fields[key]) return;
    setField(key, next);
    save(next);
  }

  function commitQuality(): void {
    const value = clampQuality(draft.quality);
    setField('quality', String(value));
    if (String(value) !== draft.quality.trim()) toast.error(MSG.common.qualityRange);
    write('quality', value);
  }

  /** 批量 PSD：先拿数量 → 超过阈值才问确认 → 带 `confirmed` 调同一条命令 */
  async function exportPsdFolder(): Promise<void> {
    const listed = await run(listPsdFiles, { tip: MSG.common.tipRootFolder });
    if (listed.status === 'error') return;

    const files = listed.value;
    if (needsBatchConfirm(files.length)) {
      const accepted = await confirm({
        title: MSG.common.confirmTitle,
        message: MSG.common.confirmBatch,
        confirmText: MSG.common.confirmContinue
      });
      if (!accepted) return;
    }
    void run(() => exportPsdFiles(files), { spin: false });
  }

  return (
    <div className="mm-common__panel">
      {/* 第一行：格式 + 品质 */}
      <div className="mm-u-row mm-common__panel-row">
        <Segment
          ariaLabel={'导出格式'}
          value={text(config.ext) === 'PNG' ? 'PNG' : 'JPG'}
          options={[
            { value: 'JPG', label: 'JPG' },
            { value: 'PNG', label: 'PNG' }
          ]}
          onChange={(value) => write('ext', value)}
        />
        {text(config.ext) === 'PNG' ? (
          /* PNG 档：与 JPG 档同一个形状 —— 「品质」标签 + 一个控件，只是控件换成下拉
             （官方就是白底下拉；两档选项少，下拉比段选更省横向空间） */
          <div className="mm-u-row mm-common__field-group">
            <span className="mm-common__field-label">{'品质'}</span>
            <SelectBox
              className="mm-common__field-select"
              options={[
                { value: 'PNG-24', label: 'PNG-24' },
                { value: 'PNG-8', label: 'PNG-8' }
              ]}
              value={flag(config.png8) ? 'PNG-8' : 'PNG-24'}
              onChange={(value) => write('png8', value === 'PNG-8')}
            />
          </div>
        ) : (
          /* 「品质 + 输入框」先自成一个整体：外层铺满只分出「段选 | 这一组」。
             三个元素平铺会被均分空隙，二字就飘到中间去了 */
          <div className="mm-u-row mm-common__field-group">
            <span className="mm-common__field-label">{'品质'}</span>
            <TextField
              title={'品质1-100'}
              inputMode="decimal"
              value={draft.quality}
              onChange={(next) => setField('quality', next)}
              onSubmit={commitQuality}
              onBlur={commitQuality}
            />
          </div>
        )}
      </div>

      {/* 保存到：label + [子目录名输入框 / 两个基目录]（2026-11-04 语义变更，见下注释） */}
      <div className="mm-common__form-row">
        <span className="mm-common__form-label">{'保存到'}</span>
        <div className="mm-u-col mm-common__form-body">
          {/*
            语义（用户 2026-11-04 定）：输入框填的是**子目录名**，不是绝对路径 ——
            `1200` + 桌面 = `桌面/1200/`，PNG 档再进 `桌面/1200/PNG/`。
            所以这里没有「选择目录」按钮：目录由基目录单选 + 名字拼出来，不再让用户选盘符。
            旧键 `path`（绝对路径）不再读，值原样留在文件里。
          */}
          <TextField
            title={'导出子目录名（留空 = 直接放进基目录）'}
            placeholder={'子目录名（可留空）'}
            value={draft.subdir}
            onChange={(next) => setField('subdir', next)}
            onSubmit={(value) => {
              const next = value.trim();
              setField('subdir', next);
              write('subdir', next);
            }}
            onBlur={() => commit('subdir', (value) => value.trim(), (value) => write('subdir', value))}
          />
          <div className="mm-u-row">
            <RadioButton
              name="common-path-type"
              label={'桌面'}
              title={'导出到桌面（PNG 会再进一层 PNG 文件夹）'}
              checked={num(config.pathType) === 1}
              onChange={() => write('pathType', 1)}
            />
            <RadioButton
              name="common-path-type"
              label={'文件所在目录'}
              title={'导出到当前文档所在目录（PNG 会再进一层 PNG 文件夹）'}
              checked={num(config.pathType) === 2}
              onChange={() => write('pathType', 2)}
            />
          </div>
        </div>
      </div>

      <div className="mm-divider" />

      {/* 这 4 个是一组（子目录名来源 + 保存方式），包起来按「组内」4 排，
          不包的话会各占一块、被面板的块间距拉开（2026-11-02） */}
      <div className="mm-u-col mm-common__stack">
        <CheckBox
          label={'用当前工程名作子目录名'}
          checked={flag(config.subdirFromDoc)}
          onChange={(value) => write('subdirFromDoc', value)}
        />
        <CheckBox
          label={'保存后自动打开所在目录'}
          checked={flag(config.autoOpenFolder)}
          onChange={(value) => write('autoOpenFolder', value)}
        />
        <RadioButton
          name="common-save-type"
          label={'使用导出Web方式(可以切片)'}
          checked={num(config.saveType) === 1}
          onChange={() => write('saveType', 1)}
        />
        <RadioButton
          name="common-save-type"
          title={'与ctrl+shift+s保存一样'}
          label={'使用另存为方式(不压缩)'}
          checked={num(config.saveType) === 2}
          onChange={() => write('saveType', 2)}
        />
      </div>

      <div className="mm-divider" />

      {/* 命名抽屉：开合走 cyShowName + setOption 落盘，与压缩 / 所在目录两块同构 */}
      <IconPanelGroup
        openId={flag(options.cyShowName) ? 'name' : ''}
        onOpenChange={(next) =>
          void run(() => setOption('cyShowName', next === 'name'), { spin: false })
        }
      >
        <IconPanel id="name" title={'命名'} trigger={sectionTrigger('命名')} panel={<>
        <TextField
          title={'命名'}
          placeholder={'重命名'}
          value={flag(config.layerName) ? layerName : draft.name}
          onChange={(next) => setField('name', next)}
          onSubmit={(value) => write('name', value.trim())}
          onBlur={() => commit('name', (value) => value.trim(), (value) => write('name', value))}
        />
        <div className="mm-u-row">
          <CheckBox
            label={'图层名'}
            title={'使用当前图层名字'}
            checked={flag(config.layerName)}
            onChange={(value) => write('layerName', value)}
          />
          <CheckBox
            label={'自动编号'}
            title={'不覆盖原图，使用数字编号命名。不支持多个切片哦'}
            checked={flag(config.isNumber)}
            onChange={(value) => write('isNumber', value)}
          />
        </div>
        </>}
        />
      </IconPanelGroup>

      <IconPanelGroup
        exclusive={false}
        openId={flag(options.cyShowCompress) ? 'compress' : ''}
        onOpenChange={(next) =>
          void run(() => setOption('cyShowCompress', next === 'compress'), { spin: false })
        }
      >
        <IconPanel id="compress" title={'压缩尺寸 & 加水印'} trigger={sectionTrigger('压缩尺寸 & 加水印')} panel={<>
        <div className="mm-u-row mm-common__panel-row">
          <TextField
            title={'导出宽度'}
            value={draft.width}
            onChange={(next) => setField('width', next)}
            onSubmit={(value) => writeCompress('width', value.trim())}
            onBlur={() => commit('width', (value) => value.trim(), (value) => writeCompress('width', value))}
          />
          <TextField
            title={'导出高度'}
            value={draft.height}
            onChange={(next) => setField('height', next)}
            onSubmit={(value) => writeCompress('height', value.trim())}
            onBlur={() => commit('height', (value) => value.trim(), (value) => writeCompress('height', value))}
          />
        </div>
        <TextField
          title={'水印文件'}
          value={draft.watermark}
          onChange={(next) => setField('watermark', next)}
          onSubmit={(value) => {
            const next = value.trim().replace(BACKSLASH, '/');
            setField('watermark', next);
            writeCompress('watermark', next);
          }}
          onBlur={() =>
            commit(
              'watermark',
              (value) => value.trim().replace(BACKSLASH, '/'),
              (value) => writeCompress('watermark', value)
            )
          }
          rightSlot={
            <IconButton name="iconwenjianjiaguanli" className="mm-icon-btn--inline" title={'选择水印文件'} onClick={pickWatermark} />
          }
        />
        <CheckBox
          label={'同时导出原图'}
          checked={flag(compress.exportOriginalGraph)}
          onChange={(value) => writeCompress('exportOriginalGraph', value)}
        />
        </>}
        />
      </IconPanelGroup>

      <IconPanelGroup
        exclusive={false}
        openId={flag(options.cyShowSetFolder) ? 'setFolder' : ''}
        onOpenChange={(next) =>
          void run(() => setOption('cyShowSetFolder', next === 'setFolder'), { spin: false })
        }
      >
        <IconPanel id="setFolder" title={'所在目录设置'} trigger={sectionTrigger('所在目录设置')} panel={<>
        <div className="mm-u-row mm-common__panel-row">
          <Button className="mm-common__panel-btn" onClick={() => void run(openDirectory)}>
            打开所在目录
          </Button>
        </div>
        </>}
        />
      </IconPanelGroup>

      <IconPanelGroup
        exclusive={false}
        openId={flag(options.cyShowBatch) ? 'batch' : ''}
        onOpenChange={(next) =>
          void run(() => setOption('cyShowBatch', next === 'batch'), { spin: false })
        }
      >
        <IconPanel id="batch" title={'批量导出功能'} trigger={sectionTrigger('批量导出功能')} panel={<>
        <div className="mm-btn-grid mm-common__panel-row--pair">
          <Button
            className="mm-common__panel-btn"
            onClick={() => void run(() => exportLayers(1), { tip: MSG.common.progressExportFirst })}
          >
            导出一级图层
          </Button>
          <Button
            className="mm-common__panel-btn"
            onClick={() => void run(() => exportLayers(2), { tip: MSG.common.progressExportSecond })}
          >
            导出二级图层
          </Button>
        </div>
        <div className="mm-u-row mm-common__panel-row">
          <Button className="mm-common__panel-btn" onClick={() => void exportPsdFolder()}>
            批量导出文件夹所有PSD
          </Button>
        </div>
        </>}
        />
      </IconPanelGroup>

    </div>
  );
}
