import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import LoginGate from './LoginGate.tsx';
import { getActiveUserNamespace } from './engine/api';
import './index.css';

registerSW({ immediate: true });

// Keep each account's existing browser-persisted workspace isolated.
const storage = Storage.prototype;
const nativeGet = storage.getItem;
const nativeSet = storage.setItem;
const nativeRemove = storage.removeItem;
const nativeClear = storage.clear;
const prefix = (key: string) => {
  const user = getActiveUserNamespace();
  return `marketlab:${user}:${key}`;
};
storage.getItem = function (key: string) {
  return this === window.localStorage ? nativeGet.call(this, prefix(key)) : nativeGet.call(this, key);
};
storage.setItem = function (key: string, value: string) {
  return nativeSet.call(this, this === window.localStorage ? prefix(key) : key, value);
};
storage.removeItem = function (key: string) {
  return nativeRemove.call(this, this === window.localStorage ? prefix(key) : key);
};
storage.clear = function () {
  if (this !== window.localStorage) return nativeClear.call(this);
  const userPrefix = prefix('');
  for (let i = this.length - 1; i >= 0; i--) {
    const key = this.key(i);
    if (key?.startsWith(userPrefix)) nativeRemove.call(this, key);
  }
};

createRoot(document.getElementById('root')!).render(
  <LoginGate><App /></LoginGate>
);
