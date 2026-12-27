import * as vscode from 'vscode';
import { basename } from 'node:path';
import type { TopicWatchService } from '../services/topicWatchService';
import { createTranslator } from '../webviews/sidePanel/i18n/dictionary';
import type { HomePanelProvider } from './HomePanelProvider';

export class HomeTreeItem extends vscode.TreeItem {
  constructor(
    label: string,
    icon: string,
    command?: vscode.Command,
    description?: string,
    readonly children?: HomeTreeItem[]
  ) {
    super(
      label,
      children?.length ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None
    );
    this.iconPath = new vscode.ThemeIcon(icon);
    this.command = command;
    this.description = description;
  }
}

export class HomeActivityViewProvider implements vscode.TreeDataProvider<HomeTreeItem> {
  private readonly changed = new vscode.EventEmitter<HomeTreeItem | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  constructor(
    private home: HomePanelProvider,
    private watches: TopicWatchService
  ) {}
  refresh() {
    this.changed.fire(undefined);
  }
  dispose() {
    this.changed.dispose();
  }
  getTreeItem(item: HomeTreeItem) {
    return item;
  }

  getChildren(item?: HomeTreeItem) {
    if (item) return item.children ?? [];
    const t = createTranslator(this.home.language);
    const open = (options = {}) => ({
      command: 'chunzen.openHome',
      title: t('home.open'),
      arguments: [options],
    });
    const pins = this.watches
      .list()
      .filter((w) => w.pinned)
      .map(
        (w) =>
          new HomeTreeItem(
            w.query,
            'star-full',
            open({ tab: 'discover', query: w.query }),
            w.unreadCount ? '+' + w.unreadCount : undefined
          )
      );
    const recent = this.home.recent.map(
      (file) =>
        new HomeTreeItem(basename(file), 'file-pdf', {
          command: 'vscode.openWith',
          title: t('library.continue'),
          arguments: [vscode.Uri.file(file), 'chunzen.pdfViewer', vscode.ViewColumn.One],
        })
    );
    return [
      new HomeTreeItem(t('home.open'), 'home', open()),
      new HomeTreeItem(t('home.pinned'), 'pin', undefined, String(pins.length), pins),
      new HomeTreeItem(
        t('home.library'),
        'library',
        open({ tab: 'library' }),
        (this.home.scanFailed ? '—' : this.home.entries.length) + ' · ' + basename(this.home.directory)
      ),
      new HomeTreeItem(t('home.recent'), 'history', undefined, undefined, recent),
    ];
  }
}
