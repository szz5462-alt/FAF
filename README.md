# fif

**fif** لغة برمجة جديدة تجمع أفضل أفكار اللغات الناجحة في تصميم واحد متناسق: وضوح Python، وأمان Rust، وتزامن Go، وأنابيب Elixir، وراحة Kotlin وSwift، وأنواع TypeScript، واختبارات Zig، مع كلمات مفتاحية عربية اختيارية.

fif ليست فكرة على الورق: هي مُصرِّف (compiler) يحوّل الكود إلى bytecode، وآلة افتراضية (VM) تنفّذه، ومكتبة قياسية، وأداة سطر أوامر، وساحة تجريب في المتصفح. لا تحتاج أي مكتبات خارجية.

*English: fif is a modern scripting language with a real bytecode compiler and VM written in plain JavaScript. It runs in Node.js and in the browser.*

## التثبيت

تحتاج Node.js 16 أو أحدث، بلا أي مكتبات إضافية.

```bash
npm install -g fif-lang        # يضيف الأمر fif
fif app.fif
```

أو من المصدر مباشرة:

```bash
git clone https://github.com/szz5462-alt/fif.git
cd fif
node bin/fif.js examples/01_hello.fif
```

وفي صفحة ويب يكفي سطر واحد، ثم `fif.run(code)`:

```html
<script src="https://cdn.jsdelivr.net/npm/fif-lang/dist/fif.js"></script>
```

## إضافة VS Code

في `dist/fif-vscode-1.3.0.vsix` إضافة تلوّن كود fif (والكلمات العربية أيضاً)، وتُظهر الأخطاء أثناء الكتابة، وتشغّل الملف واختباراته وتوقفه، مع مقتطفات جاهزة. ثبّتها من VS Code: **Extensions ← … ← Install from VSIX…**، ثم افتح أي ملف `.fif` واضغط ▶ أو Ctrl+F5. مصدرها في `editors/vscode`، ويبنيها `node build.js`.

## التشغيل السريع

```bash
fif examples/01_hello.fif                  # تشغيل برنامج
fif                                        # سطر تفاعلي (REPL)
fif test tests/core.fif                    # تشغيل كتل test
fif dis examples/02_functions.fif          # عرض الـ bytecode
fif -e 'print(2 ** 100)'                   # تشغيل سطر مباشرة
npm test                                   # كل اختبارات اللغة
node build.js                              # بناء dist/fif.js وساحة التجريب
```

بدون تثبيت عام، اكتب `node bin/fif.js` بدل `fif`. وافتح `dist/playground.html` في المتصفح لتجرّب اللغة بلا تثبيت. وفيها زر «تتبّع» يسجّل البرنامج سطراً سطراً، فترجع في الزمن وترى قيمة كل متغير ومن أين جاءت (والواجهة البرمجية نفسها متاحة: `fif.trace(code)`).

## جولة سريعة

### القيم ثابتة إلا إذا طلبت غير ذلك

```fif
let name = "fif"        // ثابت
var count = 0           // متغير
count += 1
let big = 2 ** 128      // أعداد صحيحة بلا حدود
let half = 7 / 2        // القسمة تعطي Float دائماً: 3.5، و 4 / 2 تعطي 2.0
let tags = {"سريعة", "عربية"}   // مجموعة
print("{name} {count} {big} {half} {tags}")

let ages = {سارة: 28, عمر: 31}
for who, age in ages { print(who, age) }
```

القيم الكاذبة اثنتان فقط: `false` و `nil`. `{}` خريطة فارغة، و `{1, 2}` مجموعة، و `{a, b}` بأسماء مجردة اختصار للخريطة `{a: a, b: b}`.

### كل شيء تعبير

```fif
let x = 7
let kind = if x % 2 == 0 { "زوجي" } else { "فردي" }
let size = match x {
  0 => "صفر"
  1..=9 => "آحاد"
  _ => "كبير"
}
print(kind, size, 0 < x < 10)
```

### الدوال والأنبوب

```fif
fn square(x) = x * x
fn greet(name, greeting = "مرحباً") = "{greeting} يا {name}"
print(greet("ليلى", greeting: "أهلاً"))
let total = 1..=10 |> filter(x => x % 2 == 0) |> map(square) |> sum()
print(total, 5.square())

@memo
fn fib(n) = if n < 2 { n } else { fib(n - 1) + fib(n - 2) }
print(fib(100))
```

### مطابقة الأنماط

```fif
fn describe(v) = match v {
  0 => "صفر"
  n: Int if n < 0 => "سالب"
  [] => "قائمة فارغة"
  [first, ...rest] => "تبدأ بـ {first}"
  {name} => "اسمها {name}"
  _ => "شيء آخر"
}
print(describe(-2), describe([5, 6]), describe({name: "fif"}))
```

### الهياكل والتعدادات والسمات

```fif
struct Point {
  x: Num
  y: Num = 0
  fn +(self, o) = Point(self.x + o.x, self.y + o.y)
}

enum Shape {
  Circle(r)
  Square(side)
  fn area(self) = match self {
    Circle(r) => 3.14159 * r * r
    Square(s) => s * s
  }
}

trait Named {
  fn name(self)
  fn hello(self) = "أنا {self.name()}"
}
impl Named for Point {
  fn name(self) = "نقطة"
}
print(Point(1, 2) + Point(3), Square(4).area(), Point(0).hello())
```

حقول `struct` ثابتة إلا ما يُعلَن بـ `var`.

### الأخطاء قيم

```fif
fn safe_div(a, b) = if b == 0 { Err("القسمة على صفر") } else { Ok(a / b) }
fn calc(a, b) {
  let r = safe_div(a, b)?
  Ok(r * 10)
}
print(calc(10, 2), calc(1, 0))

let v = try { [1, 2][5] } catch e { "التقطت {e.kind}" }
print(v)

fn job() {
  defer print("تنظيف")
  throw "فشل"
}
print(try job())
```

### أنواع اختيارية تُفحص فعلاً

```fif
fn add(a: Int, b: Int) -> Int = a + b
print(add(2, 3))
print(try add(2, "3"))
fn first(xs: List[Int]) -> Int? = if xs.is_empty() { nil } else { xs[0] }
print(first([]), first([7]))
```

### التزامن مثل Go

```fif
fn download(name, ms) {
  sleep(ms)
  "تم {name}"
}
print(await [spawn download("أ", 20), spawn download("ب", 5)])

let ch = channel()
spawn {
  for i in 1..=3 { ch.send(i) }
  ch.close()
}
for x in ch { print("استلمت", x) }
```

### المولّدات الكسولة

```fif
fn naturals() {
  var n = 1
  loop {
    yield n
    n += 1
  }
}
print(naturals().filter(n => n % 3 == 0).map(n => n * n).take(4).to_list())
```

### بالعربية

```fif
دالة مربع(س) = س * س
لكل ن في [1, 2, 3, 4] {
  إذا ن % 2 == 0 { اطبع("{ن} مربعه {مربع(ن)}") }
}
```

| العربية | English | العربية | English |
|---|---|---|---|
| ليكن | let | متغير | var |
| دالة | fn | أرجع | return |
| إذا | if | وإلا | else |
| لكل / لـ | for | في | in |
| طالما | while | كرر | loop |
| اكسر | break | استمر | continue |
| طابق | match | هيكل | struct |
| تعداد | enum | سمة | trait |
| نفذ | impl | صح / خطأ | true / false |
| عدم | nil | و / أو / ليس | and / or / not |
| حاول / التقط | try / catch | ارم | throw |
| انطلق / انتظر | spawn / await | أنتج | yield |
| أجل | defer | تأكد | assert |
| اطبع | print | طول | len |

### الاختبارات داخل الملف

```fif
fn slug(s) = s.lower().split().join("-")
test "slug" {
  assert slug("Hello Fif") == "hello-fif"
}
```

شغّلها بـ `fif test الملف.fif`. عند الفشل تعرض `assert` طرفي المقارنة.

### اختبارات تتحقق بنفسها

```fif
// مئة مدخل تولّده fif من الأنواع، وأي فشل يُختصر إلى أبسط مثال
test "الترتيب يحفظ الطول" for xs: List[Int] {
  assert xs.sorted().len() == xs.len()
}

// ثلاثمئة ترتيب مختلف للمهام، لكشف أخطاء التزامن
test "التحويلات تحفظ المجموع" schedules 300 {
  let requests = channel()
  var total = 100
  let owner = spawn {
    for n in requests { total -= n }
  }
  await [spawn requests.send(10), spawn requests.send(20)]
  requests.close()
  await owner
  assert total == 70
}
```

كل فشل يطبع `seed` يعيد التشغيل نفسه بالضبط: `seed 1234`. وعدد المحاولات يتغير بـ `runs 500`. وتُكتب بالعربية أيضاً: `اختبار "…" لكل س: Int مرات 50 { … }`، و `ترتيبات` و `بذرة`. المثال الكامل في `examples/14_verified.fif`.

### ملفات متعددة (من سطر الأوامر)

```fif-cli
import "utils.fif" as u
print(u.double(21))
fs.write("note.txt", "مرحبا")
print(fs.read("note.txt"), os.args)
```

## كيف تعمل fif من الداخل

| الملف | الدور |
|---|---|
| `src/lexer.js` | يحوّل النص إلى رموز، ويفهم التنسيق داخل النصوص والكلمات العربية |
| `src/parser.js` | يبني شجرة البرنامج (AST) بمحلل Pratt |
| `src/compiler.js` | يترجم الشجرة إلى bytecode، مع الإغلاقات والأنماط واستدعاء الذيل |
| `src/vm.js` | آلة افتراضية بمكدس: خيوط خفيفة، مولّدات، استثناءات، `defer`، أعداد كبيرة |
| `src/stdlib.js` | الدوال الأصلية والوحدات `math` و `random` و `json` و `time` |
| `src/prelude.js` | جزء من المكتبة القياسية مكتوب بلغة fif نفسها |
| `bin/fif.js` | أداة سطر الأوامر و REPL |
| `build.js` | يجمع اللغة في `dist/fif.js` ويبني `dist/playground.html` |

أبرز القرارات: الأعداد الصحيحة تتحول تلقائياً إلى BigInt فلا تفيض، والخيوط الخفيفة مجدولة بعدّاد تعليمات فلا يجمّد برنامج طويل المتصفح، والجمود يُكتشف ويُبلَّغ عنه، واستدعاء الذيل لا يستهلك المكدس، والعمق الزائد يعطي `StackOverflow` واضحاً.

## حدود صادقة

- fif آلة افتراضية مكتوبة بـ JavaScript: أسرع بكثير من المفسِّر البسيط، لكنها أبطأ من C وRust وGo المترجمة إلى كود الآلة.
- لا يمكن الانتظار (`await` أو `sleep` أو القنوات) داخل دالة تستدعيها المكتبة الأصلية، مثل مفتاح `sorted` أو `str()`. ضع الانتظار داخل `for`، أو استخدم `map` و `filter` لأنهما مكتوبتان بـ fif.
- لا يوجد مدير حزم بعد.

## الترخيص

MIT
