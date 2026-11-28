# 表单语言指南

同一份说明同时描述**问答、分支证据、评分与结束结果**，编译器把它翻译成接待端与自助端共用的工件（artifact）。

## 1. 表单与版本

```
form spring1
```

表单名末尾的数字即版本号（`spring1` → 修订 1）。修订版用 `extends` 继承基础表单：

```
form spring2 extends spring1
```

## 2. 问题声明

```
ask <标识> : <类型> [required] [when <条件>] [by <收集方式>]
```

- 类型：`enum [a,b,c]`、`text`、`code`、`bool`
- `required`：可问时必须填写
- `when`：适用条件（守卫），不写表示始终可问
- `by`：证据的收集方式（如 `scanner` 扫码、`clerk` 接待员代录）；`code` 类型必须声明

## 3. 条件表达式

| 写法 | 含义 |
| --- | --- |
| `zone=east` / `day!=wed` | 枚举/文本比较 |
| `badge` | 裸引用：答案存在即为真 |
| `badge.present` / `code.present` | 显式存在性测试（点号紧跟问题名） |
| `visible badge` / `badge.visible` | 可见性测试：字段当前可见**且**有有效答案 |
| `and` / `or` / `not` / 括号 | 布尔组合 |

**裸引用与 `visible` 的关键区别**：裸引用在编译期要求该问题在当前分支的每条可行路径上都可问；`visible` 是显式的运行时测试，允许问题只在子路径出现。

## 4. 分支与证据要求

```
choose east when zone=east requires visible badge or visible substitute
choose west when zone=west
```

- 分支条件必须两两互斥；当条件是同一枚举的等值匹配时，选项必须全覆盖
- `requires` 描述该分支须提交的证据，支持 `or`（任一即可）与 `and`
- 编译器按析取支逐条检查：证据引用的问题必须在对应路径上可输入

## 5. 评分

```
score east = if visible badge then 2 else 1
score west = if needSeat then 1 else 0
```

- 支持 `if-then-else`、`+`/`-` 算术与数字字面量
- **隐藏答案不得影响评分**：裸引用要求字段始终可见；被 `visible/has` 条件保护的引用只在条件成立的子路径上读取，隐藏时走 `else`

## 6. 修订声明

```
badge only when zone=east and day=wed
substitute only when zone=east and day=sat
```

`only when` 与原守卫取交集，收窄问题的适用范围。修订版的 `choose`/`score` 同 id 整体替换，新字段直接追加。

## 7. 编译器拒绝的情形

| 错误码 | 触发条件 |
| --- | --- |
| `UNKNOWN_REFERENCE` | 引用了未声明的问题 |
| `CIRCULAR_DEPENDENCY` | 问题守卫之间存在循环依赖 |
| `UNREACHABLE_REFERENCE` | 路径引用的答案在该路径尚不可输入 |
| `HIDDEN_EVIDENCE` | 证据要求引用了路径上隐藏的问题 |
| `HIDDEN_SCORE_REFERENCE` | 评分可能读取隐藏答案 |
| `OVERLAPPING_BRANCH` / `MISSING_BRANCH` | 分支重叠或枚举选项无分支 |
| `ENUM_OUT_OF_RANGE` | 比较字面量不在枚举选项内 |
| `UNKNOWN_WAY` / `MISSING_WAY` | 收集方式无入口支持或 code 未声明方式 |

## 8. 字段的三种（实际五种）运行时状态

| 状态 | 含义 | 下一步 |
| --- | --- | --- |
| `empty` | 还没填，当前可问 | 补录答案 |
| `stale` | 已失效：可见但旧答案不再有效（枚举失效、方式变化） | 重新采集 |
| `blocked` | 当前不能问：守卫不成立且无旧答案 | 改变上游选择 |
| `hidden-stale` | 旧答案随路径变化隐藏，保留草稿但不参与评分、不阻塞提交 | 无需处理，规则允许时可沿用 |
| `unsupported` | 当前入口无法核验该输入形式/收集方式 | 切换入口或改选 |
