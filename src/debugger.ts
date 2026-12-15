/**
 * Zero-dependency inline VS Code Debug Adapter for Node.js using the V8
 * Inspector Protocol (CDP) over 127.0.0.1 and Node's built-in WebSocket.
 *
 * Supports launch & attach, conditional/hit-count breakpoints, logpoints,
 * `skipFiles` blackboxing, `setVariable`, exception breakpoints, scopes,
 * expandable objects, evaluate, and Inline Values while paused.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import * as vscode from 'vscode';
import { cdpUrlToPath, formatRemoteValue, parseInspectorUrl, pathToUrlRegex, type CdpCallFrame, type CdpProperty } from './core/cdp';
import { globToRegExp } from './core/glob';
import { KEYWORDS } from './core/lexer';
import { activeFolder, activeJsTsFile, nodeExecutable } from './launchpad';
import { SELECTOR } from './providers';

interface LaunchConfig {
  request?: 'launch' | 'attach';
  program?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  runtimeExecutable?: string;
  runtimeArgs?: string[];
  stopOnEntry?: boolean;
  skipFiles?: string[];
  host?: string;
  port?: number;
}

interface BreakpointSpec {
  line: number;
  condition?: string;
  hitCondition?: string;
  logMessage?: string;
}

interface DapRequest {
  seq: number;
  command: string;
  arguments?: Record<string, unknown>;
}

function hitConditionMet(spec: string, hits: number): boolean {
  const m = /^(>=|>|==|%)?\s*(\d+)$/.exec(spec.trim());
  if (!m) return true;
  const op = m[1] ?? '>=';
  const n = Number(m[2]);
  if (op === '>') return hits > n;
  if (op === '==') return hits === n;
  if (op === '%') return n > 0 && hits % n === 0;
  return hits >= n;
}

class V8DebugSession implements vscode.DebugAdapter {
  private readonly emitter = new vscode.EventEmitter<vscode.DebugProtocolMessage>();
  readonly onDidSendMessage = this.emitter.event;

  private seq = 1;
  private cdpId = 1;
  private ws?: WebSocket;
  private child?: ChildProcess;
  private config: LaunchConfig = {};
  private frames: CdpCallFrame[] = [];
  private readonly pendingCdp = new Map<number, (res: Record<string, unknown>) => void>();
  private readonly pendingBps = new Map<string, BreakpointSpec[]>();
  private readonly fileBpIds = new Map<string, string[]>();
  private readonly bpMeta = new Map<string, { spec: BreakpointSpec; hits: number }>();
  private readonly scopeRefs = new Map<number, { objectId: string; frameId: number }>();
  private nextRef = 1;
  private disposed = false;

  private sendEvent(event: string, body?: Record<string, unknown>): void {
    if (this.disposed) return;
    this.emitter.fire({ seq: this.seq++, type: 'event', event, body });
  }

  private sendResponse(req: DapRequest, body?: Record<string, unknown>, success = true, message?: string): void {
    if (this.disposed) return;
    this.emitter.fire({ seq: this.seq++, type: 'response', request_seq: req.seq, command: req.command, success, message, body });
  }

  private cdp(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.cdpId++;
    return new Promise((resolve) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        resolve({});
        return;
      }
      this.pendingCdp.set(id, resolve);
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  handleMessage(message: vscode.DebugProtocolMessage): void {
    void this.dispatch(message as DapRequest);
  }

  private async installFileBreakpoints(file: string, bps: BreakpointSpec[]): Promise<void> {
    const prev = this.fileBpIds.get(file);
    if (prev && prev.length > 0) {
      for (const oldId of prev) {
        this.bpMeta.delete(oldId);
        await this.cdp('Debugger.removeBreakpoint', { breakpointId: oldId });
      }
    }
    const ids: string[] = [];
    const urlRegex = pathToUrlRegex(file);
    for (const bp of bps) {
      const res = await this.cdp('Debugger.setBreakpointByUrl', {
        urlRegex,
        lineNumber: Math.max(0, bp.line - 1),
        condition: bp.condition,
      });
      const bpId = typeof res.breakpointId === 'string' ? res.breakpointId : undefined;
      if (bpId) {
        ids.push(bpId);
        this.bpMeta.set(bpId, { spec: bp, hits: 0 });
      }
    }
    if (ids.length > 0) this.fileBpIds.set(file, ids);
    else this.fileBpIds.delete(file);
  }

  private async handlePaused(params: Record<string, unknown>): Promise<void> {
    this.frames = (params.callFrames as CdpCallFrame[]) ?? [];
    this.scopeRefs.clear();
    this.nextRef = 1;

    // Handle hit-count breakpoints and logpoints transparently before notifying VS Code.
    const hitIds = (params.hitBreakpoints as string[]) ?? [];
    for (const id of hitIds) {
      const meta = this.bpMeta.get(id);
      if (!meta) continue;
      meta.hits++;
      if (meta.spec.hitCondition && !hitConditionMet(meta.spec.hitCondition, meta.hits)) {
        await this.cdp('Debugger.resume');
        return;
      }
      if (meta.spec.logMessage && this.frames[0]) {
        const frameId = this.frames[0].callFrameId;
        const msg = meta.spec.logMessage;
        let rendered = '';
        let last = 0;
        for (const match of msg.matchAll(/\{([^}]+)\}/g)) {
          rendered += msg.slice(last, match.index);
          const ev = await this.cdp('Debugger.evaluateOnCallFrame', { callFrameId: frameId, expression: match[1] });
          rendered += formatRemoteValue(ev.result as CdpProperty['value']);
          last = (match.index ?? 0) + match[0].length;
        }
        rendered += msg.slice(last);
        this.sendEvent('output', { category: 'console', output: `${rendered}\n` });
        await this.cdp('Debugger.resume');
        return;
      }
    }

    const reason = String(params.reason ?? 'breakpoint');
    this.sendEvent('stopped', { reason, threadId: 1, allThreadsStopped: true });
  }

  private async connectInspector(wsUrl: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (e) => reject(e));
      ws.addEventListener('close', () => this.sendEvent('terminated'));
      ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as { id?: number; method?: string; result?: Record<string, unknown>; params?: Record<string, unknown> };
          if (msg.id !== undefined) {
            const cb = this.pendingCdp.get(msg.id);
            if (cb) {
              this.pendingCdp.delete(msg.id);
              cb(msg.result ?? {});
            }
          } else if (msg.method === 'Debugger.paused') {
            void this.handlePaused(msg.params ?? {});
          }
        } catch {
          // ignore malformed frames
        }
      });
    });

    await this.cdp('Runtime.enable');
    await this.cdp('Debugger.enable');

    // Apply `skipFiles` blackboxing patterns via CDP
    if (this.config.skipFiles?.length) {
      const patterns = this.config.skipFiles.map((g) => globToRegExp(g).source);
      await this.cdp('Debugger.setBlackboxPatterns', { patterns });
    }

    for (const [file, bps] of this.pendingBps.entries()) {
      await this.installFileBreakpoints(file, bps);
    }
    await this.cdp('Runtime.runIfWaitingForDebugger');
    if (!this.config.stopOnEntry) {
      await this.cdp('Debugger.resume');
    }
  }

  private async dispatch(req: DapRequest): Promise<void> {
    switch (req.command) {
      case 'initialize':
        this.sendResponse(req, {
          supportsConfigurationDoneRequest: true,
          supportsConditionalBreakpoints: true,
          supportsHitConditionalBreakpoints: true,
          supportsLogPoints: true,
          supportsSetVariable: true,
          supportsEvaluateForHovers: true,
          supportsTerminateRequest: true,
          exceptionBreakpointFilters: [
            { filter: 'uncaught', label: 'Uncaught Exceptions', default: false },
            { filter: 'all', label: 'All Exceptions', default: false },
          ],
        });
        this.sendEvent('initialized');
        return;

      case 'launch': {
        this.config = (req.arguments ?? {}) as LaunchConfig;
        const program = this.config.program;
        if (!program) {
          this.sendResponse(req, undefined, false, 'No program specified');
          return;
        }
        const runtime = this.config.runtimeExecutable || nodeExecutable();
        const args = [...(this.config.runtimeArgs ?? []), '--inspect-brk=127.0.0.1:0', program, ...(this.config.args ?? [])];
        const child = spawn(runtime, args, {
          cwd: this.config.cwd || activeFolder()?.uri.fsPath,
          env: { ...process.env, ...(this.config.env ?? {}) },
        });
        this.child = child;
        let connected = false;
        child.stdout?.on('data', (d) => this.sendEvent('output', { category: 'stdout', output: String(d) }));
        child.stderr?.on('data', (d) => {
          const text = String(d);
          if (!connected) {
            const wsUrl = parseInspectorUrl(text);
            if (wsUrl) {
              connected = true;
              void this.connectInspector(wsUrl).catch((err) => {
                this.sendEvent('output', { category: 'stderr', output: `Inspector connection failed: ${String(err)}\n` });
                this.sendEvent('terminated');
              });
              return;
            }
          }
          this.sendEvent('output', { category: 'stderr', output: text });
        });
        child.on('error', (err) => {
          this.sendEvent('output', { category: 'stderr', output: `Failed to launch ${runtime}: ${String(err)}\n` });
          this.sendEvent('terminated');
        });
        child.on('exit', () => this.sendEvent('terminated'));
        this.sendResponse(req);
        return;
      }

      case 'attach': {
        this.config = (req.arguments ?? {}) as LaunchConfig;
        const host = this.config.host || '127.0.0.1';
        const port = this.config.port || 9229;
        try {
          const res = await fetch(`http://${host}:${port}/json/list`, { signal: AbortSignal.timeout(5000) });
          const list = (await res.json()) as { webSocketDebuggerUrl?: string }[];
          const wsUrl = list[0]?.webSocketDebuggerUrl;
          if (!wsUrl) throw new Error('No inspector target found');
          await this.connectInspector(wsUrl);
          this.sendResponse(req);
        } catch (e) {
          this.sendResponse(req, undefined, false, String(e));
        }
        return;
      }

      case 'setBreakpoints': {
        const source = req.arguments?.source as { path?: string } | undefined;
        const bps = (req.arguments?.breakpoints as BreakpointSpec[]) ?? [];
        const filePath = source?.path;
        if (filePath) {
          this.pendingBps.set(filePath, bps);
          if (this.ws?.readyState === WebSocket.OPEN) {
            await this.installFileBreakpoints(filePath, bps);
          }
        }
        this.sendResponse(req, { breakpoints: bps.map((b) => ({ verified: true, line: b.line })) });
        return;
      }

      case 'setExceptionBreakpoints': {
        const filters = (req.arguments?.filters as string[]) ?? [];
        const state = filters.includes('all') ? 'all' : filters.includes('uncaught') ? 'uncaught' : 'none';
        await this.cdp('Debugger.setPauseOnExceptions', { state });
        this.sendResponse(req);
        return;
      }

      case 'configurationDone':
        this.sendResponse(req);
        return;

      case 'threads':
        this.sendResponse(req, { threads: [{ id: 1, name: 'Main Thread' }] });
        return;

      case 'stackTrace': {
        const stackFrames = this.frames.map((f, idx) => ({
          id: idx,
          name: f.functionName || '(anonymous)',
          source: f.url ? { path: cdpUrlToPath(f.url) } : undefined,
          line: (f.location.lineNumber ?? 0) + 1,
          column: (f.location.columnNumber ?? 0) + 1,
        }));
        this.sendResponse(req, { stackFrames, totalFrames: stackFrames.length });
        return;
      }

      case 'scopes': {
        const frameId = Number(req.arguments?.frameId ?? 0);
        const frame = this.frames[frameId];
        const scopes = (frame?.scopeChain ?? [])
          .filter((s) => s.object.objectId && s.type !== 'global')
          .map((s) => {
            const ref = this.nextRef++;
            this.scopeRefs.set(ref, { objectId: s.object.objectId!, frameId });
            return { name: s.name || s.type, variablesReference: ref, expensive: false };
          });
        this.sendResponse(req, { scopes });
        return;
      }

      case 'variables': {
        const ref = Number(req.arguments?.variablesReference ?? 0);
        const entry = this.scopeRefs.get(ref);
        if (!entry) {
          this.sendResponse(req, { variables: [] });
          return;
        }
        const res = await this.cdp('Runtime.getProperties', { objectId: entry.objectId, ownProperties: true });
        const props = (res.result as CdpProperty[]) ?? [];
        const variables = props.map((p) => {
          let childRef = 0;
          if (p.value?.objectId) {
            childRef = this.nextRef++;
            this.scopeRefs.set(childRef, { objectId: p.value.objectId, frameId: entry.frameId });
          }
          return {
            name: p.name,
            value: formatRemoteValue(p.value),
            type: p.value?.type,
            variablesReference: childRef,
          };
        });
        this.sendResponse(req, { variables });
        return;
      }

      case 'setVariable': {
        const ref = Number(req.arguments?.variablesReference ?? 0);
        const name = String(req.arguments?.name ?? '');
        const value = String(req.arguments?.value ?? '');
        const entry = this.scopeRefs.get(ref);
        const frame = entry ? this.frames[entry.frameId] : this.frames[0];
        if (!frame || !/^[A-Za-z_$][\w$]*$/.test(name)) {
          this.sendResponse(req, undefined, false, 'Cannot assign variable');
          return;
        }
        const res = await this.cdp('Debugger.evaluateOnCallFrame', {
          callFrameId: frame.callFrameId,
          expression: `${name} = (${value})`,
        });
        if (res.exceptionDetails) {
          this.sendResponse(req, undefined, false, 'Assignment threw an exception');
          return;
        }
        const val = res.result as CdpProperty['value'];
        this.sendResponse(req, { value: formatRemoteValue(val), type: val?.type });
        return;
      }

      case 'evaluate': {
        const expr = String(req.arguments?.expression ?? '');
        const frameId = Number(req.arguments?.frameId ?? 0);
        const frame = this.frames[frameId];
        const res = frame
          ? await this.cdp('Debugger.evaluateOnCallFrame', { callFrameId: frame.callFrameId, expression: expr })
          : await this.cdp('Runtime.evaluate', { expression: expr });
        if (res.exceptionDetails) {
          const ex = res.exceptionDetails as { text?: string; exception?: CdpProperty['value'] };
          const msg = ex.exception ? formatRemoteValue(ex.exception) : (ex.text ?? 'Evaluation error');
          this.sendResponse(req, undefined, false, msg);
          return;
        }
        const val = res.result as CdpProperty['value'];
        let ref = 0;
        if (val?.objectId) {
          ref = this.nextRef++;
          this.scopeRefs.set(ref, { objectId: val.objectId, frameId });
        }
        this.sendResponse(req, { result: formatRemoteValue(val), type: val?.type, variablesReference: ref });
        return;
      }

      case 'continue':
        await this.cdp('Debugger.resume');
        this.sendResponse(req, { allThreadsContinued: true });
        return;

      case 'next':
        await this.cdp('Debugger.stepOver');
        this.sendResponse(req);
        return;

      case 'stepIn':
        await this.cdp('Debugger.stepInto');
        this.sendResponse(req);
        return;

      case 'stepOut':
        await this.cdp('Debugger.stepOut');
        this.sendResponse(req);
        return;

      case 'pause':
        await this.cdp('Debugger.pause');
        this.sendResponse(req);
        return;

      case 'disconnect':
      case 'terminate':
        this.sendResponse(req);
        this.dispose();
        return;

      default:
        this.sendResponse(req);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const resolve of this.pendingCdp.values()) resolve({});
    this.pendingCdp.clear();
    this.pendingBps.clear();
    this.fileBpIds.clear();
    this.bpMeta.clear();
    this.scopeRefs.clear();
    this.frames = [];
    this.ws?.close();
    this.ws = undefined;
    this.child?.kill();
    this.child = undefined;
    this.emitter.dispose();
  }
}

export function registerDebugger(): vscode.Disposable[] {
  return [
    vscode.debug.registerDebugAdapterDescriptorFactory('openjs', {
      createDebugAdapterDescriptor() {
        return new vscode.DebugAdapterInlineImplementation(new V8DebugSession());
      },
    }),

    // Inline variable values while paused in the debugger
    vscode.languages.registerInlineValuesProvider(SELECTOR, {
      provideInlineValues(document, viewPort, context) {
        const values: vscode.InlineValue[] = [];
        const stopLine = context.stoppedLocation.end.line;
        const startLine = Math.max(viewPort.start.line, stopLine - 30);
        const endLine = Math.min(viewPort.end.line, stopLine);
        const seen = new Set<string>();
        for (let line = startLine; line <= endLine; line++) {
          const text = document.lineAt(line).text;
          const addName = (name: string, col: number): void => {
            if (!name || KEYWORDS.has(name) || seen.has(name)) return;
            seen.add(name);
            values.push(new vscode.InlineValueVariableLookup(new vscode.Range(line, col, line, col + name.length), name, false));
          };
          for (const m of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b/g)) {
            addName(m[1], (m.index ?? 0) + m[0].lastIndexOf(m[1]));
          }
          // Also show inline values for function / method / arrow parameters in scope
          const openParen = text.indexOf('(');
          const closeParen = openParen >= 0 ? text.indexOf(')', openParen + 1) : -1;
          if (openParen >= 0 && closeParen > openParen + 1 && closeParen - openParen <= 200) {
            const after = text.slice(closeParen + 1);
            if (after.includes('=>') || after.includes('{')) {
              const rawParams = text.slice(openParen + 1, closeParen);
              let cursor = 0;
              for (const part of rawParams.split(',')) {
                const idMatch = /^\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)/.exec(part);
                if (idMatch && idMatch[1] !== 'this') {
                  const nameIdx = part.indexOf(idMatch[1]);
                  addName(idMatch[1], openParen + 1 + cursor + nameIdx);
                }
                cursor += part.length + 1;
              }
            }
          }
        }
        return values;
      },
    }),

    vscode.commands.registerCommand('openjs.debugFile', async (uri?: vscode.Uri) => {
      if (!vscode.workspace.isTrusted) return;
      const target = uri ?? activeJsTsFile();
      if (!target) {
        void vscode.window.showInformationMessage(vscode.l10n.t('Open a JavaScript or TypeScript file to debug it.'));
        return;
      }
      await vscode.debug.startDebugging(vscode.workspace.getWorkspaceFolder(target), {
        type: 'openjs',
        request: 'launch',
        name: 'Debug Current JS/TS File',
        program: target.fsPath,
      });
    }),
  ];
}
