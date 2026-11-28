// 表单语言的统一错误模型：所有报错都带来源文件与行号，便于定位说明。
export class FormLanguageError extends Error {
  constructor(message, { file, line, code, cause } = {}) {
    const where = file ? `${file}${line ? `:${line}` : ''}：` : '';
    super(`${where}${message}`, { cause });
    this.name = 'FormLanguageError';
    this.code = code ?? 'FORM_LANGUAGE_ERROR';
    this.file = file ?? null;
    this.line = line ?? null;
  }
}

export class CompileError extends FormLanguageError {
  constructor(message, context = {}) {
    super(message, context);
    this.name = 'CompileError';
    this.code = context.code ?? 'COMPILE_ERROR';
  }
}
