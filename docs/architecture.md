# 架构与处置模型

## 1. 模块分层

```
src/
  dsl/
    lexer.mjs      行式词法分析（token 带文件/行/列）
    parser.mjs     递归下降语法分析，生成 AST
    logic.mjs      DNF、可满足性、守卫蕴含（covers）
    merge.mjs      修订版合并（only when / choose / score 替换）
    errors.mjs     带来源位置的错误模型
  compiler/
    compiler.mjs   语义检查 + 工件生成（含 sha256 哈希）
    registry.mjs   表单窗口：发布、版本管理、坏表单隔离
  engine/
    evaluate.mjs   条件求值、字段状态、证据、评分、提交判定、入口建议
    migrate.mjs    草稿跨版本续填
    ledger.mjs     提交台账（路径+证据+哈希，可追溯、冻结）
    runner.mjs     联调场景运行器（消费 episodes）
  cli/
    compile.mjs    编译入口
    scenario.mjs   联调入口
```

## 2. 编译期路径检查

编译器不依赖任何页面样本数据，保证“样本碰巧为空”无法掩盖错误：

1. **循环检测**：在字段守卫的引用图上做 DFS 三色标记，环直接报 `CIRCULAR_DEPENDENCY`
2. **DNF 展开**：所有条件展开为析取范式，每个合取支是一组文字（等值、不等值、present、hidden、visible）
3. **可满足性**：同字段的矛盾等值、枚举外取值、present/hidden 冲突判为不可满足
4. **守卫蕴含 `covers(source, target)`**：来源的每条可行路径都必须落在目标问题的适用守卫内——这是“答案在该路径已可输入”的形式化判据
5. **证据析取支**：`requires` 的每个析取支单独检查，支内证据在“分支 ∧ 该支”路径上必须可问
6. **评分隔离**：裸引用要求始终可见；`if visible x` 保护的引用按条件路径检查

## 3. 运行时答案可见性

所有答案访问都经过同一个 `effectiveAnswer` 漏斗：

```
字段守卫不成立        → null（屏幕上不存在）
答案标记 stale        → null（失效，不参与评分）
入口不接受输入形式/way → null（unsupported）
枚举值越界            → null
否则                  → { value, way }
```

因此条件求值、证据判断、评分共用同一套可见性语义，隐藏答案在任何环节都无法影响结果。

## 4. 两端口等价性

接待端（desk）与自助端（self）的差异只声明在主机能力里：

```json
{ "forms": ["enum","bool","code"], "ways": ["scanner","clerk"] }
```

- 工件本身不含端口特化逻辑，两端口跑同一份求值代码
- 同一份充分证据在两个入口得到相同的分支、评分与提交结论（有测试锁定）
- 入口差异只影响“能否录入/核验”：自助端没有 `clerk` 方式时，代录证据判为 `unsupported`，并给出可切换入口或改选建议

## 5. 草稿续填的保真规则

迁移对每个旧答案依次判定：

1. **收集方式保真**：字段声明 way 与旧答案 way 不一致 → `way-changed`，重开
2. **前置条件**：守卫不再成立 → `no-longer-visible`，值保留为 `hidden-stale`，重开
3. **适用范围**：枚举值不在新选项内 → `enum-out-of-range`，重开
4. **入口核验**：当前入口无法验证 → `host-cannot-verify`，重开
5. 其余答案沿用；新版新增的可问问题进入 `reopen` 清单；无关字段原样保留

只有前置条件、字段适用范围、收集过程三者都保真时，草稿才能直接待提交。

## 6. 证据沿用规则

旧扫描凭证能否在新路径沿用，由工作规则（即表单语言本身）决定：

- 字段在新路径**可见**且 way/类型保真 → 沿用为有效证据
- 字段在新路径**隐藏** → 凭证保留在草稿但标记 `hidden-stale`，不参与评分也不阻塞提交
- 这使“活动时间改过后，旧凭证无法证明当前场次”的场景得到确定性处理

## 7. 可追溯提交

每次提交在台账中固化为不可变记录：

- `formName` / `revision` / `artifactHash`：当时生效的表单版本
- `branch` / `path`：命中的分支与全部分支匹配情况
- `evidence`：当时有效的证据（值、way、字段类型、声明 way）
- `states`：提交时刻的全字段状态快照
- `recordHash`：记录内容的 sha256

历史提交按其声明版本永久固化，新版规则不会改判旧结果；从任一处置结果都能回溯到当时的路径与有效证据。

## 8. 本地联调

```sh
npm run compile    # 编译 inputs/forms 下的表单
npm run scenario   # 运行完整联调脚本（含入口拒绝/切换/续填/追溯）
npm test           # 43 个测试
```

`episodes` 动作：`resume <草稿> <版本>`、`use <入口>`、`enter <草稿> <字段> <值> <way>`、`submit <草稿>`、`lookup <记录>`。
