import { MockupWorkspace } from '@nkzw/design/mockups';
import { createRoot } from 'react-dom/client';

createRoot(document.getElementById('root')!).render(
  <MockupWorkspace
    render={({ variant }) => <div>{variant}</div>}
    renderChoices={({ Saved, Search }) => (
      <div>
        {Search} and {Saved}
      </div>
    )}
    review={{
      decisions: ['Search', 'Saved'].map((title) => ({
        id: title,
        options: [
          { id: 'rows', label: 'Rows' },
          { id: 'cards', label: 'Cards' },
        ],
        recommendation: { option: 'cards', reason: 'Covers make books easier to recognize.' },
        revision: 'first',
        task: 'Find a book.',
        title,
      })),
      id: 'results',
      title: 'Results',
    }}
  />,
);
