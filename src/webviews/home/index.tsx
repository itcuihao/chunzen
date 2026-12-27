import { createRoot } from 'react-dom/client';
import { HomeApp } from './HomeApp';
import { receive } from './store';
import { send } from './vscode';
import './styles/home.css';
window.addEventListener('message', (event) => receive(event.data));
createRoot(document.getElementById('root')!).render(<HomeApp />);
send({ type: 'home-request-state' });
