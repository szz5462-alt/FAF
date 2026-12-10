# fif for VS Code

Support for the [fif programming language](https://github.com/szz5462-alt/fif) in VS Code.

- **Colours** for fif code, Arabic keywords included (`ليكن`، `دالة`، `لكل`…), strings with `{…}` interpolation, comments and numbers.
- **Errors as you type**: syntax errors and unknown names are underlined, with a suggestion when a name looks misspelt.
- **Run** (▶ at the top of the editor, or Ctrl+F5) shows the output in the *fif* panel. `import`, `fs` and `os` work as on the command line.
- **Test** runs the file's `test` blocks, including tests on generated inputs (`for x: T`) and explored schedules (`schedules N`), and underlines each failing assert.
- **Stop** ends a program that runs too long.
- **Snippets**: `fn`, `struct`, `enum`, `for`, `match`, `test`, `testfor`, `testschedules`.

`input()` needs a terminal: run `fif file.fif` there for programs that read input.

## بالعربية

إضافة للغة fif في VS Code: تلوين الكود (والكلمات العربية أيضاً)، وإظهار الأخطاء أثناء الكتابة، وتشغيل الملف (زر ▶ أو Ctrl+F5) وتشغيل اختباراته وإيقافه، ومقتطفات جاهزة.

To install it from a file: **Extensions → … → Install from VSIX…** and choose `fif-vscode-*.vsix`.
