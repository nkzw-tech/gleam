import { Button, SegmentedControl } from '@nkzw/design';
import { useState } from 'react';
import type { metrics } from './metrics.ts';

export function MetricChart({ data }: { data: NonNullable<ReturnType<typeof metrics>> }) {
  const { columns, labels } = data;
  const [metric, setMetric] = useState('0');
  const [index, select] = useState(0);
  const [table, toggle] = useState(false);
  const column = columns[Number(metric)];
  return (
    <div className="metricChart" data-table={table}>
      <div className="row">
        {!table && columns.length > 1 && (
          <SegmentedControl
            label="Metric"
            onChange={setMetric}
            options={columns.map(({ name }, i) => ({ label: name, value: String(i) }))}
            value={metric}
          />
        )}
        <i />
        <Button onClick={() => toggle(!table)} size="small" variant="quiet">
          {table ? 'Chart' : 'Table'}
        </Button>
      </div>
      {!table && (
        <>
          <div className="row">
            <strong>{labels[index]}</strong>
            <i />
            {columns.map(({ cells, name }) => (
              <span key={name}>
                {name} <strong>{cells[index]}</strong>
              </span>
            ))}
          </div>
          <div aria-label={column.name} className="metricBars" role="group">
            {labels.map((label, i) => (
              <button
                aria-label={label + ' ' + column.cells[i]}
                aria-pressed={index === i}
                key={label}
                onClick={() => select(i)}
                onFocus={() => select(i)}
                onPointerEnter={() => select(i)}
                title={label + ' · ' + column.cells[i]}
                type="button"
              >
                <span style={{ height: (84 * column.values[i]) / column.max }} />
                <small>{label}</small>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
