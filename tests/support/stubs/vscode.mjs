/**
 * 伪 vscode，供 node --test 加载依赖 vscode 的源码模块。
 * 测试通过 globalThis.__chunzenTestConfig 读写任意配置项，
 * 通过 globalThis.__chunzenTestFs 注入内存文件系统（缺省所有读取失败）。
 */
function configRoot() {
  return (globalThis.__chunzenTestConfig ||= {});
}

function joinPath(base, ...parts) {
  const basePath = base && base.fsPath ? base.fsPath : String(base ?? '');
  const fullPath = [basePath, ...parts].join('/').replace(/\/+/g, '/');
  return {
    fsPath: fullPath,
    scheme: 'file',
    toString: () => 'file://' + fullPath
  };
}

function getConfiguration(section) {
  const CONFIG = configRoot();
  const bucket = CONFIG[section] || (CONFIG[section] = {});
  return {
    get: (key, dflt) => (key in bucket ? bucket[key] : dflt),
    has: (key) => key in bucket,
    inspect: (key) => {
      // 测试可通过 globalThis.__chunzenTestInspect[section][key] 注入 inspect 结果
      const inspectRoot = globalThis.__chunzenTestInspect || {};
      const sectionInspect = inspectRoot[section];
      if (sectionInspect && key in sectionInspect) return sectionInspect[key];
      if (key in bucket) {
        return {
          key,
          defaultValue: undefined,
          globalValue: undefined,
          workspaceValue: bucket[key],
          workspaceFolderValue: undefined
        };
      }
      return {
        key,
        defaultValue: undefined,
        globalValue: undefined,
        workspaceValue: undefined,
        workspaceFolderValue: undefined
      };
    },
    update: async (key, value, target) => {
      if (globalThis.__chunzenTestUpdateError) {
        throw globalThis.__chunzenTestUpdateError;
      }
      (globalThis.__chunzenTestConfigUpdates ||= []).push({ section, key, value, target });
      bucket[key] = value;
    }
  };
}

function testFs() {
  return globalThis.__chunzenTestFs || {
    readFile: async () => { throw new Error('ENOENT'); },
    writeFile: async () => {},
    createDirectory: async () => {}
  };
}

const api = {
  env: {
    get language() {
      return globalThis.__chunzenTestLocale;
    }
  },
  workspace: {
    getConfiguration,
    fs: {
      readFile: (uri) => testFs().readFile(uri),
      writeFile: (uri, data) => testFs().writeFile(uri, data),
      createDirectory: (uri) => testFs().createDirectory(uri)
    }
  },
  window: {
    showInformationMessage() {},
    showErrorMessage() {},
    showWarningMessage() {},
    createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} })
  },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  Uri: {
    file: (p) => ({ fsPath: p, scheme: 'file', toString: () => 'file://' + p }),
    joinPath
  },
  commands: { executeCommand: async () => undefined }
};

export default api;
export const workspace = api.workspace;
export const window = api.window;
export const ConfigurationTarget = api.ConfigurationTarget;
export const Uri = api.Uri;
export const commands = api.commands;
export const env = api.env;

export const version = '1.85.0';
