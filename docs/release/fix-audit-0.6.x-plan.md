# خطة إصلاح ملاحظات تدقيق 0.6.0 (فرع `fix/audit-0.6.x`)

- الأساس: `master` عند `4d3ab92` (0.6.0 + 21 إصلاحًا). كل العمل على `fix/audit-0.6.x` فقط؛ لا commit على master ولا merge ولا PR ولا force-push.
- المرجع: تقرير التدقيق (`dotmix-audit/AUDIT-REPORT.md`) وأدلته، و`CONTRIBUTING.md`.
- لا رفع للإصدار: كل التغييرات إصلاحات داخلية بلا تغيير في الواجهة العامة، فتدخل تحت `Unreleased` في CHANGELOG. رقم 0.6.1 قرار المالك عند النشر.

## القواعد التي يلتزم بها كل تغيير

1. حسب `CONTRIBUTING.md`: commit اختبار يعيد إنتاج الخلل ويفشل على الكود الحالي (`test: reproduce …`)، ثم commit الإصلاح (`fix: …`) الذي يجعله ينجح. أسجل نتيجة الاختبار قبل وبعد في الأدلة.
2. لا تخفيف لأي اختبار أو عتبة أو ميزانية حجم أو لقطة. مرجع API يُحدَّث فقط لمداخل مسماة ومبررة.
3. `@dotmix/runtime` بلا dependencies، الملفات ≤ 500 سطر، لا regex لتحليل الكود.
4. بعد كل إصلاح: build، الاختبارات على Node 22 و 24، تغطية sync على Node 24، الحجم `--check`، digests، cycles، `measure:sync`.

## الإصلاحات بالترتيب

### 1. H1 — حقن وسوم عبر أسماء خصائص الـ spread في SSR (عالية)
- السبب: `__escapeAttr(name, val)` يكتب `name` كما هو. أي مفتاح في كائن `{...spread}` أو كائن خصائص `head` يحوي مسافة أو `"` أو `>` أو `=` أو `/` يكسر الوسم.
- الإصلاح: قاعدة واحدة لاسم الخاصية الصالح، مطابقة لقواعد HTML (لا محارف تحكم ولا مسافات ولا `" ' < > / = \``)، في:
  - مقدمة SSR (`compiler-ssr/src/escape.ts`): اسم غير صالح → لا يُكتب شيء.
  - الـ runtime (`runtime/src/dom/attributes.ts` → `setAttribute`): اسم غير صالح → يُسقط مع تحذير `MIX_SEC_HTML_CONTEXT`، بدل أن يرمي `InvalidCharacterError` ويقطع الـ spread في منتصفه.
- الاختبار: `tests/security/attribute-name-injection.test.mjs` (بلا happy-dom، يعمل هنا): يعرض قالبًا بـ spread مفاتيحه `x onmouseover=alert(1) y` و`"><img src=x onerror=alert(1)>` وغيرها، ويتحقق أن الناتج لا يحوي أي وسم أو خاصية محقونة، وأن الأسماء العادية (`data-x`, `aria-label`, `viewBox`, `xlink:href`) تبقى. وجزء runtime بعنصر بسيط يتحقق من الإسقاط والتحذير واستمرار الـ spread.
- الأداء: فحص الاسم يدخل في `classifyAttribute` المخزّن مؤقتًا لكل اسم، فلا كلفة لكل تحديث.

### 2. H2 — قائمة معالجات الأحداث تفشل مفتوحة (عالية، تراجع في 2fcc418)
- السبب: قائمة صريحة من 125 اسمًا؛ أي معالج غير مدرج (`oncommand`, `onselectstart`, `onwebkitanimationend`, `onbeforecopy`, `onfullscreenchange`, `onpagereveal`, `onscrollsnapchange`…) يمر كخاصية نصية.
- الإصلاح: سياسة مغلقة افتراضيًا مثل `sanitizer-dompurify`: كل اسم يطابق `on` + حروف ASCII فقط محظور، إلا قائمة صغيرة لأسماء معروفة ليست معالجات (`once`, `online`, `onboarding`)، فيبقى اختبار slice-a (`on-custom`, `data-onclick` مسموحة) صحيحًا. نفس القاعدة في الـ runtime و SSR.
- الحجم: حذف قائمتي الـ 125 اسمًا يصغّر runtime و compiler-ssr.
- الاختبار: `tests/security/event-handler-policy.test.mjs` (بلا happy-dom): الأسماء الـ 19 من التدقيق + اختلاف حالة الأحرف + محارف تحكم، في `isForbiddenAttribute` وفي `__escapeAttr`، وتطابق الـ runtime و SSR على مجموعة أسماء واحدة.

### 3. M1 — حفظ لقطة المحرك القديم يضيع عند إغلاق الصفحة أو خروج العملية (متوسطة، تراجع في 2271ede)
- السبب: الحفظ على `setTimeout(0)` مع `unref()` بعد انتهاء وعد التعديل، ولا شيء يكتبه عند إخفاء الصفحة أو إغلاقها أو خروج Node.
- جرّبت أولًا أن ينتظر كل تعديل كتابة اللقطة: صحيح لكنه يجعل 1000 إدخال متتابع ~1.3 ث بدل ~90 مللي ث (كتابة اللقطة كاملة لكل إدخال). رفضته حفاظًا على الأداء.
- الإصلاح المعتمد: يبقى الدمج كما هو، وتُكتب كل لقطة معلّقة عند `pagehide` و`visibilitychange` إلى hidden و`beforeExit` في Node (الكتابة تبدأ داخل المعالج)، و`close()` ينتظر الكتابة. الكتابات لنفس المفتاح لا تتداخل، وفشل الكتابة لا يصبح unhandled rejection.
- الاختبار: `tests/sync-engine/api/legacy-snapshot-durability.test.mjs` (6 حالات، منها عملية Node فرعية تخرج مباشرة بعد `await insert()`، وحارس أداء للدمج).

### 4. مشكلة الـ CI (السبب الفعلي من سجلات GitHub Actions)
- الـ CI أحمر على master منذ c66bb0d. قبل 9014205 كان السبب خطوة الحجم (حلّها المالك في 4d3ab92). منذ 9014205 وحتى 4d3ab92 (التشغيل 52222938785) لا يفشل إلا `Run test suites` على windows-latest مع Node 22 و 24 و 26: اختباران في `tests/cli/phase0-reaudit-slice-b.test.mjs` (السطران 61 و 82) يحصلان على `/proj/src/...` بدل `/src/...`. كل وظائف ubuntu والتغطية ناجحة (lint و perf والحجم ضمنها).
- السبب: `resolveSpanFile` في `cli/src/dev-errors.ts` يحسب الجذر بـ `path.resolve` (على Windows يصبح `/proj` ‏`D:/proj`) ويقارنه بمسار الملف كما هو. نفس الخلل مع حرف قرص صغير (`d:\...`).
- الإصلاح: حلّ مسار الملف المطلق وتوحيد حرف القرص بالطريقة نفسها قبل المقارنة.
- الاختبار: `tests/cli/dev-errors-windows-paths.test.mjs` يشغّل الوحدة بدلالات مسارات Windows (`node:path` → `path.win32` مع قرص D:) عبر loader hook، فيتحقق من حالة Windows على أي نظام.
- lint: الأخطاء الثمانية في تقرير التدقيق تظهر فقط مع ESLint 10؛ CI يستخدم 9.39.5 وخطوة lint ناجحة فيه، فلم ألمسها (تنظيف لإصدار غير مستخدم).

### 4ب. H3 جديد — خصائص head تُكتب بلا سياسة الخصائص (عالية)
- وجدته أثناء H1: `useHead` (meta و link و htmlAttrs و bodyAttrs)، وتوجيه `<head>`، ومجمّع head في `server-node`، وتجميع الصفحات الثابتة، كلها تكتب اسم الخاصية كما هو بلا فلترة. مسار SSR `__escapeAttr` يُتجاوز كلما كان هناك مجمّع head. الصفحات الثابتة كانت تبني RegExp من الاسم.
- الإصلاح: كل كاتب head يتخطى ما يرفضه `isForbiddenAttribute` (الذي صار يشمل الأسماء غير الصالحة)، ويُهرَّب الاسم قبل بناء النمط. لا export جديد.
- الاختبار: `tests/security/head-attribute-policy.test.mjs` (بلا happy-dom، مع document بسيط).

### 5. M2 — لقطة API حمراء (منخفضة)
- أثبت أولًا أن 145 من 149 فرقًا سببها حذف التعليقات فقط (البناء بـ `tsc -b` وحده يترك 15 فرقًا في 6 دوال)، وأن الـ digests مطابقة.
- ثم أحدّث المرجع من البناء الحالي، وأسرد في رسالة الـ commit كل مدخل تغيّر: مداخل التعليقات، والدوال الست (`ReplicableArray`, `syncCollection`, `QuarantineInspector`, `computeDigestHex`, `computeDigestSync`, `sha256Hex`) مع الـ commit الذي غيّرها (2271ede و a833430)، وأي مدخل يغيّره إصلاح M1. لا أغيّر أداة اللقطة.

### 6. CHANGELOG
- قسم `Unreleased` → `Security` و `Fixed` لـ H1 و H2 و H3 و M1 وإصلاح Windows.

## الحجم والميزانيات (اقتراح فقط، لا تعديل)
- لن أرفع أي ميزانية. أقيس `measure-size.mjs` و`size-report.mjs` قبل وبعد، وأتوقع نقصًا في runtime و compiler-ssr بعد H2.
- اقتراح للمالك: الميزانيات الحالية = الحجم المقاس + 10%، وهي هامش واسع يسمح بنمو صامت. أقترح هامشًا ثابتًا صغيرًا (مثلًا +2% أو +512 B لكل حزمة، أيهما أكبر) مع مراجعة صريحة لكل رفع. القرار للمالك.

## التسليم
- رفع `fix/audit-0.6.x` فقط (`git push -u origin fix/audit-0.6.x`) دون merge. إن فشل الرفع: git bundle + أوامر الرفع في `dotmix-fix/` بمجلد المشروع.
- تقرير: الفرع ورأسه، كل إصلاح واختباره، حالة الـ CI، الحجم والأداء والتغطية قبل/بعد، وما بقي غير متحقق.
