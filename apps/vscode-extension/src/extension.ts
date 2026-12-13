import crypto from "node:crypto";
import path from "node:path";
import * as vscode from "vscode";
import { LocalCompletionProvider } from "./completions.js";
import { ChatController } from "./controller.js";
import { buildWebviewHtml } from "./webview.js";

const SECRET_KEYS = [
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "OPENROUTER_API_KEY",
] as const;

async function loadSecretEnv(
  secrets: vscode.SecretStorage
): Promise<Record<string, string | undefined>> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const key of SECRET_KEYS) {
    const val = await secrets.get(key);
    if (val) {
      env[key] = val;
    }
  }
  return env;
}

class HintLoopChatViewProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private readonly controller: ChatController;

  constructor(
    private readonly context: vscode.ExtensionContext,
    workspaceRoot: string,
    env: Record<string, string | undefined>
  ) {
    this.controller = new ChatController({
      workspaceRoot,
      catalogPath: path.resolve(
        context.extensionPath,
        "..",
        "..",
        "shared",
        "catalog.json"
      ),
      env,
      onEvent: (evt) => {
        this.view?.webview.postMessage(evt);
      },
    });
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    const nonce = crypto.randomBytes(16).toString("hex");
    webviewView.webview.html = buildWebviewHtml({
      nonce,
      cspSource: webviewView.webview.cspSource,
      workspaceName: path.basename(this.controller.workspaceRoot),
    });

    webviewView.webview.onDidReceiveMessage(async (msg) => {
      if (msg.type === "route") {
        const res = this.controller.previewRoute(String(msg.task ?? ""));
        webviewView.webview.postMessage({ type: "routing", ...res });
      } else if (msg.type === "run") {
        try {
          await this.controller.runTask(String(msg.task ?? ""));
        } catch (err) {
          webviewView.webview.postMessage({
            type: "error",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      } else if (msg.type === "approval") {
        this.controller.submitApproval(String(msg.approvalId), {
          approved: Boolean(msg.approved),
          corrections: Array.isArray(msg.corrections)
            ? msg.corrections.map(String)
            : undefined,
        });
      }
    });
  }

  getController(): ChatController {
    return this.controller;
  }
}

export async function activate(
  context: vscode.ExtensionContext
): Promise<void> {
  const workspaceRoot =
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
  const env = await loadSecretEnv(context.secrets);

  const cfg = vscode.workspace.getConfiguration("hintloop");
  const completionProvider = new LocalCompletionProvider({
    baseUrl: cfg.get<string>("ollamaBaseUrl", "http://127.0.0.1:11434"),
    enabled: cfg.get<boolean>("localOnlyCompletions", true),
  });

  const chatProvider = new HintLoopChatViewProvider(
    context,
    workspaceRoot,
    env
  );

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("hintloop.chatView", chatProvider),
    vscode.commands.registerCommand("hintloop.openChat", () => {
      vscode.commands.executeCommand("hintloop.chatView.focus");
    }),
    vscode.commands.registerCommand("hintloop.routeSelection", () => {
      const editor = vscode.window.activeTextEditor;
      const text = editor?.document.getText(editor.selection) || "Inspect file";
      const file = editor?.document.uri.fsPath;
      const res = chatProvider
        .getController()
        .previewRoute(text, file ? [file] : []);
      vscode.window.showInformationMessage(
        `HintLoop Tier: ${res.decision.tier} | Model: ${res.selectedModel ?? "none"}`
      );
    }),
    vscode.commands.registerCommand(
      "hintloop.toggleLocalOnlyCompletions",
      () => {
        completionProvider.enabled = !completionProvider.enabled;
        vscode.window.showInformationMessage(
          `HintLoop local-only completions: ${completionProvider.enabled ? "ON" : "OFF"}`
        );
      }
    ),
    vscode.languages.registerInlineCompletionItemProvider(
      { pattern: "**" },
      {
        async provideInlineCompletionItems(document, position) {
          const prefix = document.getText(
            new vscode.Range(new vscode.Position(0, 0), position)
          );
          const suffix = document.getText(
            new vscode.Range(
              position,
              new vscode.Position(document.lineCount, 0)
            )
          );
          const result = await completionProvider.provideCompletion(
            prefix,
            suffix,
            document.languageId
          );
          if (!result) {
            return [];
          }
          return [new vscode.InlineCompletionItem(result.text)];
        },
      }
    )
  );
}

export function deactivate(): void {
  // No background resources to clean up
}
