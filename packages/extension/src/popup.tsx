import '@consensys/kernel-ui/styles.css';
import { App } from '@consensys/kernel-ui';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';

import { agentTab } from './agent-console.ts';
import { streamDemoTab } from './stream-demo.ts';

createRoot(document.getElementById('root') as HTMLElement).render(
  createElement(App, { extraTabs: [streamDemoTab, agentTab] }),
);
