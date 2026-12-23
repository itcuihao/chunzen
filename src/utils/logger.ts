import type { OutputChannel } from 'vscode';

let outputChannel: OutputChannel | undefined;

function formatTimestamp(date: Date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const mmm = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${mmm}`;
}

function writeLog(level: 'INFO' | 'WARN' | 'ERROR', msg: string): void {
  if (!outputChannel) return;
  outputChannel.appendLine(`[${formatTimestamp()}] [${level}] ${msg}`);
}

export function initLogger(channel: OutputChannel | undefined): void {
  outputChannel = channel;
}

export function logInfo(msg: string): void {
  writeLog('INFO', msg);
}

export function logWarn(msg: string): void {
  writeLog('WARN', msg);
}

export function logError(msg: string): void {
  writeLog('ERROR', msg);
}
