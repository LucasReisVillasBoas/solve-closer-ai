import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { DeskSession } from './features/sessao/DeskSession';
import './design-system/mesa.css';

createRoot(document.getElementById('root')!).render(<DeskSession><App /></DeskSession>);
