import { useEffect, useId, useRef, useState } from 'react'
import { ChartScatter, Check, X } from 'lucide-react'
import { defaultGraphPreferences, labelSizes, logBases, metricLabels } from './graph-layout'
import type { Axis, GraphPreferences, Metric, Scale, Size } from './graph-layout'

type Tab = 'x' | 'y' | 'size' | 'advanced'
const tabs = [
  { id: 'x', label: 'X Axis' }, { id: 'y', label: 'Y Axis' },
  { id: 'size', label: 'Size' }, { id: 'advanced', label: 'Advanced' },
] as const
const metrics: Metric[] = ['citation', 'references', 'publication']
const descriptions = {
  citation: 'How many papers cite this work.',
  references: 'How many works this paper cites.',
  publication: 'The year the paper was published.',
  fixed: 'Give all nodes the same radius.',
}

function Scaling({ scale, base, onChange }: {
  scale: Scale
  base: number
  onChange: (change: Partial<Pick<Axis, 'scale' | 'base'>>) => void
}) {
  return <>
    <label className="layout-row">Interpolation
      <select value={scale} onChange={(event) => onChange({ scale: event.currentTarget.value as Scale })}>
        <option value="linear">Linear</option><option value="log">Logarithmic</option>
      </select>
    </label>
    {scale === 'log' && <label className="layout-row">Log base
      <select value={base} onChange={(event) => onChange({ base: Number(event.currentTarget.value) })}>
        {logBases.map((base) => <option key={base} value={base}>{base}</option>)}
      </select>
    </label>}
  </>
}

export function LayoutSettings({ value, onChange, onClose }: {
  value: GraphPreferences
  onChange: (settings: GraphPreferences) => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<Tab>('x')
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  function changeAxis(axis: 'x' | 'y', changes: Partial<Axis>) {
    onChange({ ...value, [axis]: { ...value[axis], ...changes } })
  }

  function changeSize(changes: Partial<Size>) {
    onChange({ ...value, size: { ...value.size, ...changes } })
  }

  return <dialog ref={ref} className="layout-settings" aria-labelledby={id} onCancel={(event) => { event.preventDefault(); onClose() }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <div className="layout-settings-inner">
      <header>
        <span className="layout-emblem"><ChartScatter size={20} /></span>
        <h2 id={id}>Layout Settings</h2>
        <button type="button" className="icon-button" aria-label="Close Layout Settings" onClick={onClose}><X size={21} /></button>
      </header>
      <div className="layout-selection">
        <div className="layout-tabs" aria-label="Layout settings sections">
          {tabs.map(({ id, label }) => <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}
        </div>
        <button type="button" className="layout-reset" disabled={JSON.stringify(value) === JSON.stringify(defaultGraphPreferences)} onClick={() => onChange(defaultGraphPreferences)}>Reset</button>
      </div>
      <div className="layout-content">
        {(tab === 'x' || tab === 'y') && metrics.map((metric) => {
          const axis = value[tab]
          const selected = axis.metric === metric
          return <div key={metric} className={`layout-option${selected ? ' active' : ''}`}>
            <button type="button" className="layout-option-button" aria-pressed={selected} aria-label={metricLabels[metric]} onClick={() => changeAxis(tab, { metric })}>
              <strong>{metricLabels[metric]}{selected && <Check size={17} />}</strong>
              <small>{descriptions[metric]}</small>
            </button>
            {selected && <div className="layout-fields">
              {metric === 'publication' ?
                <label className="layout-row" title="Space the publication years present in this project evenly">Compact
                  <input type="checkbox" checked={axis.compact} onChange={(event) => changeAxis(tab, { compact: event.currentTarget.checked })} />
                </label> : <Scaling scale={axis.scale} base={axis.base} onChange={(change) => changeAxis(tab, change)} />}
              <label className="layout-row">Reverse
                <input type="checkbox" checked={axis.reverse} onChange={(event) => changeAxis(tab, { reverse: event.currentTarget.checked })} />
              </label>
            </div>}
          </div>
        })}
        {tab === 'size' && (['fixed', 'citation', 'references'] as const).map((metric) => {
          const selected = value.size.metric === metric
          const title = metric === 'fixed' ? 'Fixed' : metricLabels[metric]
          return <div key={metric} className={`layout-option${selected ? ' active' : ''}`}>
            <button type="button" className="layout-option-button" aria-pressed={selected} aria-label={title} onClick={() => changeSize({ metric })}>
              <strong>{title}{selected && <Check size={17} />}</strong>
              <small>{descriptions[metric]}</small>
            </button>
            {selected && metric !== 'fixed' && <div className="layout-fields">
              <Scaling scale={value.size.scale} base={value.size.base} onChange={changeSize} />
            </div>}
          </div>
        })}
        {tab === 'advanced' && <div className="layout-advanced">
          <h3>Citation arrows</h3>
          <label className="layout-row">Show citation arrows
            <select value={value.arrows} onChange={(event) => onChange({ ...value, arrows: event.currentTarget.value as GraphPreferences['arrows'] })}>
              <option value="always">Always</option><option value="selection">On selection</option><option value="never">Never</option>
            </select>
          </label>
          <label className="layout-row">Arrows point towards
            <select value={value.direction} onChange={(event) => onChange({ ...value, direction: event.currentTarget.value as GraphPreferences['direction'] })}>
              <option value="cited">Cited paper</option><option value="citing">Citing paper</option>
            </select>
          </label>
          <h3>Graph display</h3>
          <label className="layout-row">Aspect ratio
            <select value={value.aspect} onChange={(event) => onChange({ ...value, aspect: event.currentTarget.value as GraphPreferences['aspect'] })}>
              <option value="free">Free</option><option value="square">Square</option>
            </select>
          </label>
          <label className="layout-row">Label size
            <select value={value.labelSize} onChange={(event) => onChange({ ...value, labelSize: Number(event.currentTarget.value) })}>
              {labelSizes.map((size) => <option key={size} value={size}>{size} px</option>)}
            </select>
          </label>
          <label className="layout-row">Avoid collisions
            <input type="checkbox" checked={value.collisions} onChange={(event) => onChange({ ...value, collisions: event.currentTarget.checked })} />
          </label>
        </div>}
      </div>
    </div>
  </dialog>
}
