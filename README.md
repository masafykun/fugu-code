# Fugu Code

**Sakana Fugu / Fugu Ultra** 専用のエージェント型コーディングアシスタント。VS Code のサイドバーとして動作する拡張機能です。

## なぜ作ったか

一般的なエージェント型クライアント（Cline など）は、モデルに対して OpenAI の厳格な
`tool_calls` プロトコルを要求します。Fugu はマルチエージェント・オーケストレーション型
モデルであり、この形式を安定して満たせず、*"Invalid API Response: returned tool calls
that Cline cannot process"* といったエラーになります。

Fugu Code は代わりに**寛容なテキストプロトコル**を採用しています。モデルは通常のフェンスド
コードブロックを出力するだけでよく、これはどのチャットモデルでも生成できます。これにより、
エージェントのループ（読み込み → 書き込み → 実行 → 観測 → 継続）が Fugu 上でも安定して動作します。

## アクションプロトコル

モデルは以下のフェンスドブロックを出力することでワークスペースを操作します。

- ファイルの作成・上書き（全文を出力）:
  ````
  ```fugu-write path/to/file.ext
  <ファイルの全内容>
  ```
  ````
- シェルコマンドの実行（ワークスペースルートで実行）:
  ````
  ```fugu-run
  npm test
  ```
  ````
- ファイルを文脈に読み込む:
  ````
  ```fugu-read path/to/file.ext
  ```
  ````

各アクションはサイドバーで承認が必要です（種類ごとに自動承認の設定が可能）。

## セットアップ

1. アクティビティバーの **Fugu Code** ビューを開く。
2. 初回メッセージ送信時に Sakana API キー（`fish_…`）を貼り付けるか、コマンド
   **Fugu: Set API Key** を実行する。キーは VS Code の SecretStorage に保存されます。
   - SecretStorage が空の場合のフォールバック: 環境変数 `FUGU_API_KEY`、または `~/.fugu/key`。

## チャット履歴

- 会話は 1 ターンごとに `~/.fugu/history/<id>.json` へ**自動保存**されます。
- VS Code を再起動・リロードすると、**最後に開いていた会話が自動で復元**されます。
- サイドバー上部の**履歴アイコン（🕐）**から過去のチャットを一覧・選択して開けます。
- コマンド **Fugu: Delete Chat** で不要な会話を削除できます。

## 設定

| 設定キー | 既定値 | 意味 |
|---|---|---|
| `fuguCode.model` | `fugu-ultra` | `fugu-ultra`（高品質）または `fugu`（高速） |
| `fuguCode.baseUrl` | `https://api.sakana.ai/v1` | OpenAI 互換エンドポイント |
| `fuguCode.autoApproveReads` | `true` | 読み取り専用のファイル読込を自動承認 |
| `fuguCode.autoApproveCommands` | `false` | シェルコマンドを自動承認（安全のため OFF 推奨） |
| `fuguCode.autoApproveWrites` | `false` | ファイル書き込みを自動承認 |
| `fuguCode.maxIterations` | `12` | 1 メッセージあたりのエージェントループ上限 |

## デバッグ

すべての API 通信とキー解決の状況は、出力チャンネル **Fugu Code**
（表示 → 出力 → "Fugu Code"）に記録されます。

## ライセンス

MIT
