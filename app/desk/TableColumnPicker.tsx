"use client";
import { ArrowDown, ArrowUp, Columns3, RotateCcw } from "lucide-react";
import Popover from "./Popover";
import {
  DEFAULT_TABLE_COLUMN_PREFS,
  TABLE_COLUMN_MAP,
  moveTableColumn,
  toggleTableColumn,
  type TableColumnId,
  type TableColumnPrefs,
} from "./libraryMeta";

export default function TableColumnPicker({
  prefs,
  onChange,
}: {
  prefs: TableColumnPrefs;
  onChange: (next: TableColumnPrefs) => void;
}) {
  const hidden = new Set(prefs.hidden);
  const visibleCount = prefs.order.length - hidden.size;

  return (
    <Popover
      className="col-picker-popover"
      triggerClass="desk-control col-picker-btn"
      label="自定义表格列"
      trigger={
        <>
          <Columns3 size={14} />
          <span>列设置 ({visibleCount})</span>
        </>
      }
    >
      <div className="col-picker-body" onClick={(e) => e.stopPropagation()}>
        <div className="col-picker-head">
          <strong>表格呈现内容</strong>
          <button
            type="button"
            className="col-reset-btn"
            title="恢复默认列与顺序"
            onClick={() => onChange(DEFAULT_TABLE_COLUMN_PREFS)}
          >
            <RotateCcw size={12} />
            重置
          </button>
        </div>

        <label className="col-bilingual-toggle">
          <input
            type="checkbox"
            checked={prefs.bilingualTitle}
            onChange={(e) =>
              onChange({ ...prefs, bilingualTitle: e.target.checked })
            }
          />
          <span>标题列双语显示（附带中文译名）</span>
        </label>

        <div className="col-picker-list">
          {prefs.order.map((id: TableColumnId, idx) => {
            const spec = TABLE_COLUMN_MAP.get(id);
            if (!spec) return null;
            const checked = spec.locked || !hidden.has(id);
            return (
              <div key={id} className="col-picker-row">
                <label className="col-picker-check">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={spec.locked}
                    onChange={() => onChange(toggleTableColumn(prefs, id))}
                  />
                  <span>{spec.label}</span>
                  {spec.locked && <em>固定</em>}
                </label>
                <div className="col-picker-move">
                  <button
                    type="button"
                    aria-label={`上移 ${spec.label}`}
                    title="上移"
                    disabled={idx === 0}
                    onClick={() => onChange(moveTableColumn(prefs, id, -1))}
                  >
                    <ArrowUp size={12} />
                  </button>
                  <button
                    type="button"
                    aria-label={`下移 ${spec.label}`}
                    title="下移"
                    disabled={idx === prefs.order.length - 1}
                    onClick={() => onChange(moveTableColumn(prefs, id, 1))}
                  >
                    <ArrowDown size={12} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </Popover>
  );
}
