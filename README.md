# InkEcho

**读懂一个故事，创作自己的故事。**

InkEcho 是本地优先的文学阅读与创作工作台。导入自己有权使用的小说或稿件，在原作的章节和证据基础上问答、阅读、构思情节与创作独立分支。

![阅读正文时使用书边对话及可定位原文引用](assets/studio-preview.png)

*原创示例《潮线校时》，连续问答实际生成后截取。*

## 开始使用

需要 Python 3.11+。

```bash
python -m venv .venv
# macOS / Linux
source .venv/bin/activate
# Windows PowerShell: .venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python server.py
```

访问 [http://127.0.0.1:5173](http://127.0.0.1:5173)。

1. **打开一本书**：导入自己的 TXT、Markdown、HTML、DOCX、EPUB、FB2 或 PDF，或使用原创示例 [《潮线校时》](examples/潮线校时.txt)。
2. **阅读与探讨**：选中一段就可唤出「问这段」，在书边自然追问，点击出处回到原文。没有连接模型时也能上传和阅读。
3. **写自己的故事**：读到页末直接继续写，或选中原文「从这里改写」开启分支，助手建议直接出现在稿件末尾。候选段可修改、采纳、舍弃；稿件可保存、撤销、另存分支及导出 Markdown，不改原作。

写作时可直接回看手稿起点和本次参考的原文，不必离开编辑区。 选中手稿中的一句话或点击「查前文」输入关键词，可在起点以前查找原作（长稿中可按 Alt+Shift+F）。在原文页可返回查找或手稿；不调用模型，也不将检索结果当作事实核定。 如需让下次续写优先参考某段原作，可在原文页选择文字或直接点「加入下次续写参考」；返回手稿可点击参考核对原文，也可移除或清空。最多三处，仅点击起草时发送，成功起草后清空。如果仍是同版手稿，可在候选的「此次参考的原文」中明确点击「复用本次参考」再次加入，未点击则不会自动带入。未生成时不发送给模型，不改变原作或已采纳稿件。另存为分支不会先覆盖原手稿；跨窗口修改发生冲突时，两份文字均保留，作者可查看或下载旧副本。新导入的作品更谨慎识别编号正文，旧作品保留原有章节坐标以保护已创建的手稿。

新版书桌的原作问答只读取当前可见位置及之前的原文；它不会自动读入后文或其他稿件；同一阅读位置可以自然追问，切换阅读位置或稿件版本后开启新会话。明确提及可唯一定位的章节时优先选取该章证据；未读章节和同名歧义不猜测。没有可用词面线索时会谨慎说明未找到匹配，而不是补造原文。更多工具中的旧版对话、原作搜索与空间记忆保留既有行为，**不等同于严格阅读模式**。旧项目仍可从原有工具进入；新手稿保存在本机 `.inkecho-data/studio.sqlite3`，备份时连同原文和数据目录一并保存，勿用旧项目备份覆盖新版手稿。

## 连接模型（可选）

复制 `.env.example` 为 `.env`。模型默认使用本地 Ollama；也支持 OpenAI、Azure 和 OpenAI-compatible 服务。请在本机配置密钥，不要提交到 GitHub。

**本地 Ollama**

```dotenv
INK_ECHO_PROVIDER=ollama
INK_ECHO_OLLAMA_BASE_URL=http://127.0.0.1:11434/v1
INK_ECHO_OLLAMA_MODEL=qwen3:8b
```

替换为已在机器上实际运行的模型名；也可连接 llama.cpp、LM Studio 或 vLLM。

书桌默认逐段显示模型返回的正文，可停止生成；未完成的预览不会成为正式手稿。若使用只支持非流式响应的兼容服务，在 `.env` 中设置 `INK_ECHO_STUDIO_STREAM=0`，不会在流式请求失败后自动重复调用模型。

如需试验长篇续写，可在 `.env` 设置 `INK_ECHO_WRITE_POLICY=raw_history_v1` 后重启。仍从「继续写」进入；模型会额外参考手稿起点以前的相关原文，点击「此次参考的原文」可回看。它不会另调模型建索引，但会拉长输入；慢速本机模型建议保留默认。删除此项并重启即可还原。

**OpenRouter 免费路由（可选，需自己的授权 key）**

```dotenv
INK_ECHO_PROVIDER=compatible
INK_ECHO_COMPATIBLE_BASE_URL=https://openrouter.ai/api/v1
INK_ECHO_COMPATIBLE_MODEL=openrouter/free
INK_ECHO_COMPATIBLE_API_KEY=your_authorized_key
```

从 [OpenRouter 官方账户](https://openrouter.ai/settings/keys) 创建自己的 key。免费路由受可用性与配额限制，不添加付费 fallback。小模型能连通不等于能可靠理解剧情。正式问答建议从 4B 以上模型起步，并验证时序、归属与引用；复杂创作或长篇推理优先更强模型。远程模型会接收当前任务所需的文本，请仅在接受该数据边界时使用。详见[官方免费模型说明](https://openrouter.ai/docs/guides/routing/routers/free-router)。

## 设计原则

- **原作与创作分离**：独立作品空间，原文只读，创作属于作者自己的稿件。
- **证据与阅读边界**：以章节、原文片段和版本作为依据；区分原作陈述、合理推断和未知。引用标题本身不是语义正确性的证明。
- **局部、增量记忆**：原文直接可检索，已存在结构化抽取、审查、checkpoint 和关联检索机制；全文构建按连续窗口处理而非截断章节预览；语义提取是否完整仍需评估。新版书桌目前使用前缀范围内的词面召回与原文，不宣称已经实现完整的角色知识图、状态演算或任意长篇推理。
- **本地优先**：本机原文、项目和派生数据位于私有数据目录。远程调用只发送当前任务所需上下文，勿上传密钥或未经授权的内容。

进阶原作记忆版本、后台构建与历史项目交接见 [架构说明](docs/ECPHORY_MEMORY_ARCHITECTURE.md) 和 [docs/](docs/)。

## 开发

`server.py` 为本地 HTTP 入口，`inkecho/` 包含解析、证据与记忆逻辑，`frontend/` 为浏览器资源。开发时遵循 [AGENTS.md](AGENTS.md)。

```bash
node --check frontend/app.js
python -m unittest discover -s tests -p 'test_*.py'
```

测试只是工程门禁，实际质量需在有许可的故事、清楚的阅读边界和真实创作流程下评估。公开示例为原创；不要将真实小说、用户稿件或运行日志提交到仓库。

## License

代码许可证待项目所有者确定。使用第三方作品须遵守其权利与许可。
