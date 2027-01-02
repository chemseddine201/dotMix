# إطار عمل dotMix — المعمارية المترجمة للويب

<p align="center">
  <b>قوالب مترجمة مسبقًا · تعديل مباشر على DOM · إشارات دقيقة · بدون Virtual DOM</b>
</p>

<p align="center">
  <b>العربية</b> | <a href="README.md"><b>English</b></a> | <a href="FEATURES.ar.md"><b>المميزات</b></a>
</p>

---

## ما هو dotMix؟

**dotMix** (`.mix` للغة JavaScript و `.tix` للغة TypeScript الصارمة) هو إطار عمل حديث لواجهات الويب قائم على الترجمة المسبقة (Ahead-Of-Time Compiler-Native UI Framework).

بدلاً من مقارنة شجرة DOM افتراضية أو تفسير القوالب وقت التشغيل، يترجم **dotMix** القوالب مسبقاً (AOT) إلى JavaScript يعدّل DOM الحقيقي مباشرة: لا يُلمس إلا النص أو الخاصية المرتبطة بالإشارة التي تغيّرت.

النواة هي المترجم و`@dotmix/runtime` والموجّه وSSR/SSG. أما الصلاحيات ومزامنة CRDT والأدوات المساعدة وبقية القطع المتقدمة فهي حزم اختيارية تضيفها فقط عندما يحتاجها تطبيقك.

### النواة والحزم الاختيارية

| الطبقة | الحزم |
| :--- | :--- |
| **النواة** | حزم المترجم و`@dotmix/runtime` و`@dotmix/router` وأدوات SSR/SSG |
| **إضافات اختيارية وقت التشغيل** | `@dotmix/permissions` و`@dotmix/forms` و`@dotmix/helpers` و`@dotmix/sync` و`@dotmix/stream` و`@dotmix/interop` و`@dotmix/image` و`@dotmix/sanitizer-dompurify` |
| **أدوات التطوير** | `@dotmix/cli` و`@dotmix/vite-plugin` و`@dotmix/language-server` وحزم المترجم |

لا تدخل الحزم الاختيارية في القالب الأدنى، ولا ينبغي أن تدخل مخرجات vendor للإنتاج الأدنى إلا إذا استوردها التطبيق.

---

## ابدأ بالنواة

يترجم dotMix القوالب مسبقًا إلى تعديلات مباشرة على DOM، فلا يلمس تغيّر الإشارة إلا النص أو الخاصية المرتبطة بها بدل مقارنة Virtual DOM.

```bash
npx -p @dotmix/cli@0.7.2 mix create my-app --template minimal --ts --css
```

القالب الافتراضي هو أصلًا هذا العداد المعتمد على النواة فقط. محتوى `src/App.tix`:

```text
import { signal } from "@dotmix/runtime/core";

export default function App() {
  const count = signal<number>(0);
  return (
    <button type="button" onClick={() => count.set(count() + 1)}>
      Count: {count()}
    </button>
  );
}
```

شغّل `cd my-app && npm install && npm run dev`.

**الحجم بلا خلط:** تحتوي حزمة `@dotmix/runtime@0.7.2` المضغوطة على 325,948 بايت بعد فك الضغط عبر 108 ملفات؛ هذا حجم الحزمة المنشورة (JavaScript وتصريحات؛ خرائط المصدر تُبنى محليًا ولا تُشحن)، وليس ما ينزّله المتصفح. وفي بناء العداد الأدنى الافتراضي المقاس لإصدار 0.7.2، كان JavaScript القابل للوصول 27 ملفًا و127,538 بايت خامًا، و33,890 بايت كمجموع gzip لكل ملف، و29,660 بايت كمجموع brotli لكل ملف. لم تدخل الصلاحيات ولا النماذج ولا الأدوات المساعدة ولا مزامنة CRDT في مخرجات vendor. أي رقم أصغر للـruntime هو قياس بحدود مختلفة، وليس كلفة دخول هذا التطبيق.

---

## أبرز المميزات

| الميزة | كيف يحققها dotMix |
| :--- | :--- |
| **بدون DOM افتراضي** | تعليمات مترجمة تعدّل فقط النص أو الخاصية التي تغيّرت، دون مقارنة أشجار أو تمريرة توفيق. |
| **بلا اعتماديات خارجية في حزم النواة والإضافات وقت التشغيل** | `@dotmix/runtime` بلا أي اعتمادية. وتعتمد حزم الموجّه والصلاحيات والنماذج والأدوات المساعدة والمزامنة والتدفق والتوافق وخادم Node فقط على `@dotmix/runtime`؛ وتستعمل محولات الصور والتنقية اعتماديات نظيرة اختيارية. أما حزم المترجم فهي أدوات تطوير وتستعمل TypeScript/css-tree حيث يبين جدول الحزم. |
| **صلاحيات RBAC/ABAC اختيارية** | توفر `@dotmix/permissions` المكوّن `<Can>`، وموضوعات صلاحيات تفاعلية، وإلغاء فحوص الصلاحيات غير المتزامنة، وحراسة المسارات قبل التحميل. (حماية للواجهة فقط؛ يجب فرض الصلاحيات على الخادم أيضاً). |
| **مناطق زمنية اختيارية بلا قاعدة tzdata** | تحويل المناطق الزمنية IANA في `@dotmix/helpers/datetime` عبر واجهة `Intl` في المنصة، دون تضمين قاعدة بيانات للمناطق. |
| **عميل HTTP اختياري** | `@dotmix/helpers/http`: معترضات (interceptors)، وإعادة المحاولة مع التباطؤ، ومنع تكرار الطلبات، والتخزين المؤقت، والخطاف التفاعلي `useHttp`. |
| **حالة CRDT اختيارية تعمل دون اتصال** | `@dotmix/sync`: مجموعات محلية أولاً مع ساعات Lamport، وفهرسة كسرية، وعمليات موقّعة، وتخزين دائم في IndexedDB. |
| **مفاتيح قوائم آمنة بوضعين** | يعمل `{each}` الضمني مع الكائنات العادية بلا حقل `id` (بهوية المرجع مع فض التكرار تلقائياً)؛ بينما تفرض المفاتيح الصريحة (`{each (x, i, key) in list}` أو `<Each key={...}>`) فرادة المفاتيح الأولية ذرياً وتُفحص وقت الترجمة في `.tix`. |
| **طبقة أخطاء التطوير وحدود الاحتواء** | طبقة أخطاء في المتصفح أثناء `mix dev` بإطار كود مرتبط بالخريطة المصدرية ومكدس المكونات وفتح في المحرر؛ مع حدود أخطاء `{try}`/`<ErrorBoundary>` وشبكة أمان جذرية في الإنتاج؛ ولا تُصدَّر طبقة أخطاء التطوير في `dist/` الإنتاجي. |
| **CSS معزول مع المعالجات المسبقة** | ترجمة وقت البناء لملفات `.scss` و`.sass` و`.less` و`.pcss` و`.css` مع عزل على مستوى شجرة AST وفحوص أمان. |
| **فحص TypeScript** | تُفحص مكونات `.tix` (الخصائص، الأنواع العامة، الاستيرادات) بمترجم TypeScript مقابل ملفات `.d.ts` الحقيقية. |
| **توليد المواقع الثابتة وSEO** | بناء ثابت بلا متصفح (`mix build --static`)؛ ويمكن للمسارات الثابتة فقط أن تُصدَّر بلا JavaScript، بينما تستعمل المسارات التفاعلية جزرًا تلقائية (`idle`) أو صريحة `{hydrate}` / `<Hydrate>`، وتعدد اللغات `hreflang`، و`useHead` الشامل، و`sitemap.xml`، وسياسة CSP بالبصمات. |

التفاصيل في [FEATURES.ar.md](FEATURES.ar.md).

---

## البدء السريع

> **الحالة: الإصدار 0.7.2.** هذا إصدار هوية كبير قبل 1.0. التغييرات الكاسرة من 0.6.1 موثقة في قسم الانتقال؛ أما مداخل runtime العميقة المولدة من المترجم والداخليات غير الموثقة فليست واجهة تطبيق مستقرة. للعمل على الإطار نفسه، ابنِه واختبره من هذا المستودع (`npm install` ثم `npm run build` ثم `npm test`).

> **مهجورة (deprecated):** كل إصدار قبل 0.7.2 مهجور ولا يُستعمل. وبالتحديد 0.7.1 مكسورة: خادم التطوير فيها ولّد مسارات خاطئة لاستيرادات runtime العميقة فلم يرندر `mix dev` إطلاقًا. و0.7.0 نُشرت بمخرجات بناء قديمة. استعمل 0.7.2 أو أحدث.

### 1. إنشاء مشروع جديد

```bash
# عداد أدنى يعتمد على النواة فقط (الافتراضي)، TypeScript مع CSS
npx -p @dotmix/cli@0.7.2 mix create my-app --ts --css

# قالب standard الكامل مع الحزم الاختيارية، TypeScript مع SCSS
npx -p @dotmix/cli@0.7.2 mix create my-app --template standard --ts --scss
```

### 2. هيكلية قالب standard

الهيكلية التالية لقالب `standard` الشامل للحزم الاختيارية، وليست للعداد الأدنى الافتراضي.

```text
my-app/
├── src/
│   ├── layouts/          # التخطيطات العامة الثابتة (<Outlet /> يحافظ على حالة الصفحات)
│   ├── pages/            # المكونات الممثلة للصفحات والمرتبطة بالمسارات
│   ├── components/       # عناصر الواجهة القابلة لإعادة الاستخدام ومكونات النظام
│   ├── permissions/      # قواعد صلاحيات @dotmix/permissions الاختيارية
│   ├── stores/           # مخازن الإشارات ومجموعات المزامنة الاختيارية
│   ├── styles/           # المتغيرات العامة والأنماط المعالجة مسبقاً
│   ├── routes.ts         # إعداد المسارات مع حراسة الصلاحيات التلقائية
│   └── main.mix          # نقطة الانطلاق ومزود الصلاحيات الاختياري
├── index.html            # صفحة HTML الأساسية مع نقطة التركيب #root
├── mix.config.ts         # إعدادات المشروع (المجلدات والمسار الأساسي وخيارات dev وbuild)
├── package.json
└── tsconfig.json
```

### 3. أوامر التطوير والإنتاج

```bash
cd my-app

# خادم التطوير مع التحديث الفوري للوحدات (HMR)
npm run dev

# الفحص الثابت للأنواع والتشخيص البرمجي
npm run check

# بناء الإنتاج: وحدة ES مستقلة ببصمة لكل ملف مصدر، وخريطة استيراد، وتقرير بالأحجام
npm run build

# معاينة حزمة الإنتاج محلياً مع توجيه SPA والضغط
npx mix preview

# تشغيل اختبارات المشروع (SSR ومتصفح حقيقي CDP عند الإعداد)
npx mix test

# فحص الكود وتصحيح الصياغة القديمة تلقائياً
npx mix lint --fix

# فحص إعداد المشروع بحثاً عن المشكلات الشائعة
npx mix doctor

# فحص وتحديث الحزم بأمان مع تحويلات الصياغة الآلية
npx mix upgrade --dry-run
```

كل الأوامر والخيارات: [docs/CLI.md](docs/CLI.md).

**مخرجات الإنتاج:** ينسخ `mix build` فقط وحدات الحزم التي يستوردها تطبيقك فعلًا إلى بنية مسطحة آمنة للاستضافة `vendor/<hash>/dotmix-runtime/...` (بلا مجلد `@` وبلا تكرار `dist`)، وتقرير الحجم يحسب JavaScript المنسوخة هذه. ومع `--static --prerender` تُشحن المسارات المُصيّرة مسبقًا بمحتواها داخل HTML نفسه، ظاهرًا قبل JavaScript وبدونها؛ والأجزاء التفاعلية تُرطّب كجزر.

### 4. دعم المحرر (VS Code)

تضيف إضافة `vscode-mix` لملفات `.mix` و `.tix`: تلوين الصياغة، والأخطاء المباشرة، والإكمال التلقائي، والتلميحات، والانتقال إلى التعريف (Ctrl+نقرة). وتتعامل إضافة TypeScript المضمّنة فيها مع استيراد المكونات داخل ملفات `.ts`: يُفحص `import App from "./App.tix"` دون أخطاء، وتفتح Ctrl+نقرة على المسار أو على الاسم المستورد ملفَّ المكوّن.

الإضافة غير منشورة في المتجر بعد. ابنِها وثبّتها من هذا المستودع:

```bash
# في جذر المستودع
npm install
npm run build

# تحزيم الإضافة (ملف .vsix يتضمن خادم اللغة وإضافة TypeScript)
cd editors/vscode-mix
npm run package

# التثبيت مع استبدال أي إصدار أقدم
code --install-extension vscode-mix-*.vsix --force
```

ثم نفّذ **Developer: Reload Window** (Ctrl+Shift+P، أو Cmd+Shift+P على macOS).

**مشاريع TypeScript.** ينشئ `mix create --ts` الملف `src/env.d.ts`. في مشروع موجود، أنشئه بنفسك:

```ts
// src/env.d.ts
/// <reference types="@dotmix/runtime/client" />
```

يعرّف هذا الملف مكونات `.tix` و `.mix` واستيراد ملفات الأنماط (`import "./App.css";`)، فيقبلها `tsc` والمحررات التي لا تملك الإضافة أيضاً.

**إذا لم يعمل شيء:**

| المشكلة | الحل |
| :--- | :--- |
| `Cannot find module './App.tix'` في ملف `.ts` | تأكد من وجود `src/env.d.ts` وأن `tsconfig.json` يشمله، ثم نفّذ **TypeScript: Restart TS Server**. |
| Ctrl+نقرة لا تفعل شيئاً في ملف `.tix` | تأكد في قائمة الإضافات أن **Mix / Tix Language Support** مثبتة ومفعّلة، ثم نفّذ **dotMix: Restart Language Server**. |
| أخطاء أو سجلات الإضافة | نفّذ **dotMix: Show Output Channel**. |

الدليل الكامل: [docs/VSCODE_EXTENSION_GUIDE.md](docs/VSCODE_EXTENSION_GUIDE.md).

---

## نموذج المكونات

يدعم dotMix كلاً من **JavaScript** (`.mix`) و **TypeScript** الصارمة (`.tix`) بتصميم دوال تفاعلية حديثة وأنيقة:

توجيهات dotMix مثل `{if}` و`{elseif}` و`{else}` و`{endif}` و`{each}` هي صياغة `.mix`/`.tix`. ليست صياغة JSX/TSX صالحة داخل ملفات `.jsx`/`.tsx`، ولا يدّعي هذا الإصدار دعم التوجيهات داخل JSX/TSX.

مكونات التوجيهات (`<If>` و`<Each>` و`<Switch>`…) تُستورد من `@dotmix/runtime/directives` وتُعرف وقت الترجمة من هذا المدخل فقط؛ أما مكون الصلاحيات `<Can>` فيعيش في الحزمة الاختيارية `@dotmix/permissions` لا في runtime. المرجع الكامل: [docs/DIRECTIVES.md](docs/DIRECTIVES.md).

`src/UserProfile.tix`:

```text
import "./UserProfile.scss";
import { signal } from "@dotmix/runtime/core";
import { Can } from "@dotmix/permissions";
import { useHttp } from "@dotmix/helpers/http";
import { dateTime } from "@dotmix/helpers/datetime";
import { dot } from "@dotmix/helpers/data";

export interface UserProps {
  userId: string;
  initialRole?: string;
}

export default function UserProfile(props: UserProps) {
  const user = signal({ name: "أحمد", role: props.initialRole ?? "viewer" });

  // خطاف طلبات الشبكة التفاعلي مع الإلغاء التلقائي
  const { data: stats, loading } = useHttp(`/api/users/${props.userId}/stats`);

  return (
    <div class="user-profile-card">
      <header>
        <h2>{user().name}</h2>
        <span class="updated-time">انضم {dateTime().fromNow()}</span>
      </header>

      {if loading()}
        <p class="skeleton">جاري تحميل الإحصائيات...</p>
      {elseif stats()}
        <div class="metrics">
          <span>المشاهدات: {dot.get(stats(), "metrics.views", 0)}</span>
          <span>النقاط: {dot.get(stats(), "metrics.score", 0)}</span>
        </div>
      {else}
        <p>لا توجد بيانات متاحة.</p>
      {endif}

      <Can I="edit" this={user()} fallback={<span class="badge">للقراءة فقط</span>}>
        <button class="btn-primary" onClick={() => console.log("تعديل البيانات")}>
          تعديل الملف الشخصي
        </button>
      </Can>
    </div>
  );
}
```

---

## الحزم

| الحزمة | المسؤولية | الاعتماديات |
| :--- | :--- | :---: |
| [`@dotmix/runtime`](packages/runtime) | نواة التفاعلية ومحول DOM المباشر وفحص القوائم | **صفر اعتماديات** |
| [`@dotmix/permissions`](packages/permissions) | صلاحيات RBAC/ABAC اختيارية و`<Can>` وسياق الصلاحيات | `@dotmix/runtime` فقط |
| [`@dotmix/forms`](packages/forms) | نماذج وتحقق اختياريان معتمدان على الإشارات | `@dotmix/runtime` فقط |
| [`@dotmix/router`](packages/router) | راوتر المسارات عبر Radix-Trie، محملات البيانات، حراسة الصلاحيات | `@dotmix/runtime` فقط |
| [`@dotmix/helpers`](packages/helpers) | أدوات مكتبة قياسية اختيارية (`data`, `datetime`, `http`, `async`, `web`) بلا اعتماديات خارجية | `@dotmix/runtime` فقط |
| [`@dotmix/sync`](packages/sync) | محرك مزامنة CRDT اختياري دون اتصال | `@dotmix/runtime` فقط |
| [`@dotmix/compiler-frontend`](packages/compiler-frontend) | محلل `.mix`/`.tix` واستخراج حدود التعبيرات | `@dotmix/ast` و`@dotmix/diagnostics` و`typescript` |
| [`@dotmix/compiler-semantic`](packages/compiler-semantic) | تحليل النطاقات وفحص الأنواع عبر TypeScript Compiler API | `@dotmix/ast` و`@dotmix/diagnostics` و`typescript` |
| [`@dotmix/compiler-css`](packages/compiler-css) | عزل الأنماط ومعالجة `.scss` و`.sass` و`.less` و`.pcss` | `@dotmix/ast` و`@dotmix/diagnostics` و`css-tree` |
| [`@dotmix/compiler-codegen`](packages/compiler-codegen) | توليد كود DOM المباشر وخرائط المصدر | `@dotmix/ast` و`@dotmix/compiler-css` و`@dotmix/compiler-semantic` و`@dotmix/diagnostics` و`typescript` |
| [`@dotmix/compiler-ssr`](packages/compiler-ssr) | مولد التصيير من جهة الخادم | `@dotmix/ast` و`@dotmix/compiler-css` و`@dotmix/compiler-semantic` و`@dotmix/diagnostics` و`typescript` |
| [`@dotmix/stream`](packages/stream) | تدفق SSR اختياري عبر Web Streams وترطيب جزئي؛ بيئات WinterCG مستهدفة وغير مختبرة بعد | `@dotmix/runtime` فقط |
| [`@dotmix/server-node`](packages/server-node) | خادم SSR تدفقي في Node مع رموز CSP لكل طلب | `@dotmix/runtime` فقط |
| [`@dotmix/vite-plugin`](packages/vite-plugin) | إضافة Vite وRollup مع HMR | `@dotmix/compiler-codegen` و`@dotmix/compiler-frontend` و`@dotmix/compiler-semantic` |
| [`@dotmix/cli`](packages/cli) | أداة سطر الأوامر (`mix` و`dotmix`) | حزم المترجم و`@dotmix/router` و`@dotmix/runtime` و`@dotmix/vite-plugin` |
| [`@dotmix/language-server`](packages/language-server) | بروتوكول خادم اللغة LSP للمحررات | `@dotmix/ast` و`@dotmix/compiler-frontend` و`@dotmix/compiler-semantic` و`@dotmix/diagnostics` |
| [`@dotmix/diagnostics`](packages/diagnostics) | أصناف التشخيص المشتركة ورموزها ومواضعها في المصدر | **صفر اعتماديات** |
| [`@dotmix/ast`](packages/ast) | أنواع عقد شجرة AST ومواضعها للمترجم | `@dotmix/diagnostics` |
| [`@dotmix/interop`](packages/interop) | جسور اختيارية لمكونات dotMix وإشاراتها في أطر أخرى | `@dotmix/runtime` فقط |
| [`@dotmix/sanitizer-dompurify`](packages/sanitizer-dompurify) | محول اختياري لتنقية HTML مبني على DOMPurify | `@dotmix/runtime`؛ واعتمادية نظيرة اختيارية `dompurify` |
| [`@dotmix/image`](packages/image) | مكون `<Picture>` الاختياري للصور المتجاوبة وأوضاع العناصر النائبة وتحسين AVIF/WebP | `@dotmix/runtime`؛ واعتمادية نظيرة اختيارية `sharp` |
| [`vscode-mix`](editors/vscode-mix) | إضافة VS Code لملفات `.mix` و `.tix` (غير منشورة في المتجر بعد؛ [دليل التثبيت](#4-دعم-المحرر-vs-code)) | محررات وأدوات التطوير |

## الانتقال من 0.6.1

- حدّث كل اعتماديات `@dotmix/*` إلى `0.7.2` معًا.
- استبدل `@dotmix/runtime/permissions` بـ`@dotmix/permissions` و`@dotmix/runtime/forms` بـ`@dotmix/forms`؛ وثبّت هاتين الحزمتين الاختياريتين فقط عند استعمالهما.
- استورد `Can` ورموز الصلاحيات والنماذج من الحزمة الاختيارية المالكة، لا من جذر runtime ولا من `@dotmix/runtime/directives`.
- صار `mix create` يولّد `minimal` افتراضيًا؛ أضف `--template standard` للقالب الكامل السابق.
- أعد البناء وافحص تقرير الحجم. تتبع مخرجات vendor الاستيرادات القابلة للوصول فقط.

التفاصيل الكاملة في [CHANGELOG.md](CHANGELOG.md).

---

## المتصفحات وبيئات التشغيل

يستهدف dotMix متصفحات الويب الحديثة وبيئات التشغيل المتطورة:
- **المتصفحات:** Chrome 100+ و Edge 100+ و Firefox 100+ (مختبرة)؛ Safari 15.4+ (متوقع أن يعمل، لم يُختبر بعد). المعيار ES2023.
- **معايير الويب:** قنوات البث `BroadcastChannel`، التشفير الآمن Web Crypto (`crypto.getRandomValues`)، قواعد بيانات IndexedDB و OPFS، وإشارات الإلغاء `AbortSignal`.
- **الخادم والحافة:** Node.js 22+ (مختبر في CI على 22 و24 و26). تستخدم `@dotmix/stream` واجهة Web Streams القياسية، لذا بيئات WinterCG (Cloudflare Workers و Deno و Bun) مستهدفة لكنها لم تُختبر بعد.
- **تنبيه أمني:** قواعد الصلاحيات `@dotmix/permissions` تحمي تفاعلات واجهة المستخدم وتجربة الاستخدام؛ ويجب دائماً حماية وتوثيق واجهات الـ API في الخوادم بشكل مستقل.

---

## الاختبارات

الفحوص التي يشغّلها المستودع:

```bash
# بناء جميع الحزم
npm run build

# التحقق من القواعد المعمارية والأخطاء اللغوية
npm run lint

# حزمة الاختبارات الكاملة (بلا محاكاة)
npm test

# فحص المسار الذهبي لقوالب التوليد العشرة (TypeScript و JavaScript × 5 صيغ للأنماط)
npm run test:golden

# اختبارات في متصفحات حقيقية (Chrome و Edge و Firefox)
npm run test:browser
npm run test:e2e
```

---

## النشر

انشر كل حزم `@dotmix/*` العامة بأمر واحد من جذر المستودع:

```bash
npm run publish:packages
```

يبني مخرجات جديدة أولًا — البناء ينظف كل `dist/` قبل التجميع، فلا تُشحن أبدًا ملفات قديمة من مصادر نُقلت — ثم ينشر الحزم العامة تحت `packages/` فقط (تُتخطى إضافة المحرر الخاصة). جرّب الإصدار دون نشر بـ `npm run publish:packages -- --dry-run`.

---

## الترخيص

يُنشر **dotMix** بموجب [رخصة MIT](LICENSE). © 2026–2027 [Chemseddine](https://github.com/chemseddine201) والمساهمون في dotMix.
الترجمة العربية في [LICENSE.ar.md](LICENSE.ar.md) للاطلاع فقط؛ النص الإنجليزي هو المرجع القانوني.

