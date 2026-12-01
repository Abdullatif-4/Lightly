/* ==========================================================
   خفيف | كل كود الجافاسكربت في ملف واحد

   الفهرس:
   1. التخزين (IndexedDB) ........ حفظ وقراءة الوجبات وبيانات المستخدم
   2. التطبيق .................... الحساب، العرض، الأحداث، السويتش

   قاعدة البيانات: khafeef
   ├── profile  (بيانات المستخدم، مفتاحها الثابت "main")
   └── meals    (الوجبات، مفتاحها الحقل id)
   ========================================================== */
(() => {
  /* ==========================================================
     1. التخزين (IndexedDB)
     الاستخدام داخل التطبيق:
       await KhafeefDB.getProfile()
       await KhafeefDB.saveProfile(profile)
       await KhafeefDB.getMeals()          // الأحدث أولًا
       await KhafeefDB.saveMeal(meal)      // إضافة أو تعديل
       await KhafeefDB.deleteMeal(id)
     ========================================================== */
  /* ==========================================================
     أدوات مشتركة
     ========================================================== */
  // تاريخ بالتوقيت المحلي: YYYY-MM-DD
  function dateKeyOf(timestamp = Date.now()) {
    const d = new Date(timestamp);
    const pad = (n) => String(n).padStart(2, '0');

    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // نسخة عميقة مستقلة تمامًا (للبيانات البسيطة: كائنات ومصفوفات ونصوص وأرقام)
  // نستخدمها عند نقل الوجبات بين وجباتي والسجل حتى لا يتشارك الطرفان أي بيانات
  function deepCopy(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  }

  // مجموع القيم الغذائية لقائمة مكونات (لكل مكوّن: grams + القيم لكل ١٠٠ غ)
  // round: false يرجّع القيم الدقيقة (بدون تقريب) لتفادي تراكم فروق التقريب عند الضرب في الحصص
  function sumIngredients(list, { round = true } = {}) {
    const sum = list.reduce((total, item) => {
      const factor = (Number(item.grams) || 0) / 100;

      return {
        calories: total.calories + (Number(item.calories) || 0) * factor,
        protein: total.protein + (Number(item.protein) || 0) * factor,
        carbs: total.carbs + (Number(item.carbs) || 0) * factor,
        fat: total.fat + (Number(item.fat) || 0) * factor
      };
    }, { calories: 0, protein: 0, carbs: 0, fat: 0 });

    if (!round) return sum;

    return {
      calories: Math.round(sum.calories),
      protein: round1(sum.protein),
      carbs: round1(sum.carbs),
      fat: round1(sum.fat)
    };
  }

  // قيم الحصة الواحدة بدقة كاملة: من المكونات إن وُجدت، وإلا من حقول الوجبة نفسها
  function perServing(meal) {
    if (Array.isArray(meal.ingredients) && meal.ingredients.length) {
      return sumIngredients(meal.ingredients, { round: false });
    }

    return {
      calories: Number(meal.calories) || 0,
      protein: Number(meal.protein) || 0,
      carbs: Number(meal.carbs) || 0,
      fat: Number(meal.fat) || 0
    };
  }

  // سطر في سجل اليوم = نسخة عميقة ومستقلة من الوجبة وقت التسجيل (بمكوناتها وكمياتها).
  // لا يرتبط بالوجبة الأصلية: تعديلها أو حذفها لا يغيّر السجل، والعكس صحيح.
  // المكونات والمجاميع هنا لحصة واحدة، و servings عدد الحصص.
  function makeLogEntry(meal, { servings = 1, id, date, createdAt } = {}) {
    const now = Date.now();
    const base = perServing(meal);

    const scale = (value, digits = 0) => {
      const factor = 10 ** digits;
      return Math.round(value * servings * factor) / factor;
    };

    return {
      id: id ?? `${now}-${Math.random()}`,
      date: date ?? dateKeyOf(now),
      mealId: meal.id ?? null,            // مرجع للمعلومة فقط، لا يربط البيانات
      name: meal.name,
      description: meal.description ?? meal.food ?? '',
      image: meal.image ?? null,
      ingredients: deepCopy(meal.ingredients ?? []),
      servings,
      calories: scale(base.calories),
      protein: scale(base.protein, 1),
      carbs: scale(base.carbs, 1),
      fat: scale(base.fat, 1),
      createdAt: createdAt ?? now,
      updatedAt: createdAt ?? now
    };
  }

  // العكس: وجبة بقيم الحصة الواحدة من سطر في السجل (نسخة مستقلة للتعديل أو إعادة التسجيل)
  function mealFromLogEntry(entry) {
    const servings = Number(entry.servings) > 0 ? Number(entry.servings) : 1;
    const ingredients = deepCopy(entry.ingredients ?? []);

    // قيم الحصة الواحدة بدقة كاملة (لا نقرّب هنا حتى لا يتراكم الفرق عند الضرب في الحصص)
    const totals = ingredients.length
      ? sumIngredients(ingredients, { round: false })
      : {
          calories: (Number(entry.calories) || 0) / servings,
          protein: (Number(entry.protein) || 0) / servings,
          carbs: (Number(entry.carbs) || 0) / servings,
          fat: (Number(entry.fat) || 0) / servings
        };

    return {
      id: entry.mealId ?? null,
      name: entry.name,
      description: entry.description ?? '',
      image: entry.image ?? null,
      ingredients,
      ...totals
    };
  }

  const KhafeefDB = (() => {
    const DB_NAME = 'khafeef';
    const DB_VERSION = 4;

    const STORE_PROFILE = 'profile';
    const STORE_MEALS = 'meals';
    const STORE_INGREDIENTS = 'ingredients';
    const STORE_WATER = 'water';
    const STORE_LOG = 'log';
    const PROFILE_KEY = 'main';
    const PREFS_KEY = 'prefs'; // تفضيلات الواجهة (مثل طريقة عرض وجباتي)

    // مفاتيح النسخة القديمة (localStorage) لنقل البيانات منها مرة واحدة
    const LEGACY = {
      profile: 'khafeef-profile-v1',
      meals: 'khafeef-meals-v1'
    };

    // أقصى مدة ننتظرها لفتح القاعدة (بعض البيئات تعلّق الفتح دون رد)
    const OPEN_TIMEOUT_MS = 4000;

    let dbPromise = null;

    // فتح قاعدة البيانات (وإنشاؤها أول مرة)
    function open() {
      if (dbPromise) return dbPromise;

      dbPromise = new Promise((resolve, reject) => {
        if (!('indexedDB' in window) || !window.indexedDB) {
          reject(new Error('IndexedDB غير مدعوم أو محجوب في هذا المتصفح'));
          return;
        }

        let timedOut = false;

        const timer = setTimeout(() => {
          timedOut = true;
          reject(new Error('انتهت مهلة فتح قاعدة البيانات'));
        }, OPEN_TIMEOUT_MS);

        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = (event) => {
          const db = request.result;

          if (!db.objectStoreNames.contains(STORE_PROFILE)) {
            db.createObjectStore(STORE_PROFILE);
          }

          if (!db.objectStoreNames.contains(STORE_MEALS)) {
            db.createObjectStore(STORE_MEALS, { keyPath: 'id' });
          }

          // الإصدار 2: مخزن المكونات
          if (!db.objectStoreNames.contains(STORE_INGREDIENTS)) {
            db.createObjectStore(STORE_INGREDIENTS, { keyPath: 'id' });
          }

          // الإصدار 3: مخزن الماء (سجل لكل يوم، مفتاحه التاريخ YYYY-MM-DD)
          if (!db.objectStoreNames.contains(STORE_WATER)) {
            db.createObjectStore(STORE_WATER, { keyPath: 'date' });
          }

          // الإصدار 4: سجل اليوم صار منفصلًا عن الوجبات المحفوظة
          if (!db.objectStoreNames.contains(STORE_LOG)) {
            db.createObjectStore(STORE_LOG, { keyPath: 'id' });
          }

          // الوجبات التي كانت تظهر في السجل تنتقل إليه بتاريخ يوم إضافتها
          if (event.oldVersion >= 1 && event.oldVersion < 4) {
            const logStore = request.transaction.objectStore(STORE_LOG);

            request.transaction.objectStore(STORE_MEALS).openCursor().onsuccess = (e) => {
              const cursor = e.target.result;
              if (!cursor) return;

              const meal = cursor.value;
              const createdAt = meal.createdAt ?? Date.now();

              logStore.put(makeLogEntry(meal, {
                id: `migrated-${meal.id}`,
                date: dateKeyOf(createdAt),
                createdAt
              }));

              cursor.continue();
            };
          }

          // الإصدار 2: الوجبات القديمة يصير تاريخ آخر تعديل لها = تاريخ إضافتها
          if (event.oldVersion >= 1 && event.oldVersion < 2) {
            request.transaction.objectStore(STORE_MEALS).openCursor().onsuccess = (e) => {
              const cursor = e.target.result;
              if (!cursor) return;

              const meal = cursor.value;
              const createdAt = meal.createdAt ?? Date.now();

              if (meal.createdAt == null || meal.updatedAt == null) {
                cursor.update({ ...meal, createdAt, updatedAt: meal.updatedAt ?? createdAt });
              }

              cursor.continue();
            };
          }
        };

        request.onsuccess = () => {
          const db = request.result;

          // وصل الرد بعد انتهاء المهلة: نغلق هذا الاتصال المتأخر
          if (timedOut) {
            db.close();
            return;
          }

          clearTimeout(timer);

          // إذا فُتحت نسخة أحدث في تبويب آخر، نغلق اتصالنا ليكتمل التحديث
          db.onversionchange = () => {
            db.close();
            dbPromise = null;
          };

          resolve(db);
        };

        request.onerror = () => {
          clearTimeout(timer);
          reject(request.error || new Error('تعذر فتح قاعدة البيانات'));
        };

        // محجوب بتبويب آخر: ننتظر، والمهلة أعلاه تتكفل بالباقي
        request.onblocked = () => console.warn('خفيف: فتح قاعدة البيانات ينتظر إغلاق تبويب آخر');
      });

      // عند الفشل نسمح بإعادة المحاولة لاحقًا
      dbPromise.catch(() => { dbPromise = null; });

      return dbPromise;
    }

    // تشغيل عملية داخل transaction وإرجاع نتيجتها بعد اكتمالها فعليًا
    async function transact(storeNames, mode, work) {
      const db = await open();

      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeNames, mode);
        let result;

        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('أُلغيت عملية الحفظ'));

        try {
          work(tx, (value) => { result = value; });
        } catch (error) {
          tx.abort();
          reject(error);
        }
      });
    }

    /* ---------- بيانات المستخدم ---------- */
    function getProfile() {
      return transact(STORE_PROFILE, 'readonly', (tx, setResult) => {
        tx.objectStore(STORE_PROFILE).get(PROFILE_KEY).onsuccess = (event) => {
          setResult(event.target.result ?? null);
        };
      });
    }

    function saveProfile(profile) {
      return transact(STORE_PROFILE, 'readwrite', (tx) => {
        tx.objectStore(STORE_PROFILE).put(profile, PROFILE_KEY);
      });
    }

    /* ---------- التفضيلات (تُحفظ في مخزن profile بمفتاح مستقل) ---------- */
    function getPrefs() {
      return transact(STORE_PROFILE, 'readonly', (tx, setResult) => {
        tx.objectStore(STORE_PROFILE).get(PREFS_KEY).onsuccess = (event) => {
          setResult(event.target.result ?? null);
        };
      });
    }

    function savePrefs(prefs) {
      return transact(STORE_PROFILE, 'readwrite', (tx) => {
        tx.objectStore(STORE_PROFILE).put(prefs, PREFS_KEY);
      });
    }

    /* ---------- الوجبات والمكونات ----------
       لكل عنصر تاريخان (بالميلي ثانية):
       createdAt = تاريخ الإضافة (لا يتغير)
       updatedAt = تاريخ آخر تعديل (يتحدث عند كل تعديل) */
    function stamp(item) {
      const createdAt = item.createdAt ?? Date.now();
      return { ...item, createdAt, updatedAt: item.updatedAt ?? createdAt };
    }

    // الأحدث إضافةً أولًا
    function getAllItems(storeName) {
      return transact(storeName, 'readonly', (tx, setResult) => {
        tx.objectStore(storeName).getAll().onsuccess = (event) => {
          const items = (event.target.result || []).map(stamp);
          items.sort((a, b) => b.createdAt - a.createdAt);
          setResult(items);
        };
      });
    }

    // يُستخدم للإضافة والتعديل معًا (put)
    function saveItem(storeName, item) {
      return transact(storeName, 'readwrite', (tx) => {
        tx.objectStore(storeName).put(stamp(item));
      });
    }

    function deleteItem(storeName, id) {
      return transact(storeName, 'readwrite', (tx) => {
        tx.objectStore(storeName).delete(id);
      });
    }

    const getMeals = () => getAllItems(STORE_MEALS);
    const saveMeal = (meal) => saveItem(STORE_MEALS, meal);
    const deleteMeal = (id) => deleteItem(STORE_MEALS, id);

    const getIngredients = () => getAllItems(STORE_INGREDIENTS);
    const saveIngredient = (ingredient) => saveItem(STORE_INGREDIENTS, ingredient);
    const deleteIngredient = (id) => deleteItem(STORE_INGREDIENTS, id);

    /* ---------- سجل اليوم ----------
       كل سطر: { id, date: 'YYYY-MM-DD', mealId, name, image, servings,
                 calories, protein, carbs, fat, createdAt, updatedAt } */
    function getLog(date) {
      return transact(STORE_LOG, 'readonly', (tx, setResult) => {
        tx.objectStore(STORE_LOG).getAll().onsuccess = (event) => {
          const entries = (event.target.result || [])
            .filter((entry) => entry.date === date)
            .sort((a, b) => b.createdAt - a.createdAt);

          setResult(entries);
        };
      });
    }

    // كل السطور (الأحدث أولًا): تُستخدم لاستعراض السجلات السابقة
    const getAllLog = () => getAllItems(STORE_LOG);
    const saveLogEntry = (entry) => saveItem(STORE_LOG, entry);
    const deleteLogEntry = (id) => deleteItem(STORE_LOG, id);

    /* ---------- الماء ----------
       سجل لكل يوم: { date: '2026-11-29', ml: 750, updatedAt } */
    function getWater(date) {
      return transact(STORE_WATER, 'readonly', (tx, setResult) => {
        tx.objectStore(STORE_WATER).get(date).onsuccess = (event) => {
          setResult(event.target.result ?? null);
        };
      });
    }

    function saveWater(date, ml) {
      return transact(STORE_WATER, 'readwrite', (tx) => {
        tx.objectStore(STORE_WATER).put({ date, ml, updatedAt: Date.now() });
      });
    }

    /* ---------- نقل البيانات القديمة من localStorage (مرة واحدة) ---------- */
    async function migrateFromLocalStorage() {
      let legacyProfile = null;
      let legacyMeals = null;

      try {
        legacyProfile = JSON.parse(localStorage.getItem(LEGACY.profile));
        legacyMeals = JSON.parse(localStorage.getItem(LEGACY.meals));
      } catch {
        return; // بيانات قديمة تالفة أو localStorage غير متاح
      }

      const hasProfile = legacyProfile && typeof legacyProfile === 'object';
      const hasMeals = Array.isArray(legacyMeals) && legacyMeals.length > 0;

      if (!hasProfile && !hasMeals) {
        removeLegacyKeys();
        return;
      }

      await transact([STORE_PROFILE, STORE_MEALS], 'readwrite', (tx) => {
        if (hasProfile) {
          const store = tx.objectStore(STORE_PROFILE);

          // لا نكتب فوق بيانات محفوظة بالفعل في IndexedDB
          store.get(PROFILE_KEY).onsuccess = (event) => {
            if (!event.target.result) store.put(legacyProfile, PROFILE_KEY);
          };
        }

        if (hasMeals) {
          const store = tx.objectStore(STORE_MEALS);
          const now = Date.now();

          // القديمة كانت مرتبة الأحدث أولًا، فنحافظ على الترتيب بوقت متناقص
          legacyMeals.forEach((meal, index) => {
            store.put(stamp({
              ...meal,
              id: String(meal.id ?? `${now}-${index}`),
              createdAt: meal.createdAt ?? now - index
            }));
          });
        }
      });

      removeLegacyKeys();
    }

    function removeLegacyKeys() {
      try {
        localStorage.removeItem(LEGACY.profile);
        localStorage.removeItem(LEGACY.meals);
      } catch {
        /* لا شيء نفعله */
      }
    }

    return {
      getProfile,
      saveProfile,
      getPrefs,
      savePrefs,
      getMeals,
      saveMeal,
      deleteMeal,
      getIngredients,
      saveIngredient,
      deleteIngredient,
      getLog,
      getAllLog,
      saveLogEntry,
      deleteLogEntry,
      getWater,
      saveWater,
      migrateFromLocalStorage
    };
  })();

  /* ==========================================================
     2. التطبيق
     ========================================================== */
  const $ = (selector) => document.querySelector(selector);

  // توزيع المغذيات الافتراضي (نسب مئوية من السعرات) عند عدم تخصيصه
  const DEFAULT_MACRO_PERCENTS = { protein: 25, fat: 25, carbs: 50 };
  const MACRO_KCAL = { protein: 4, fat: 9, carbs: 4 }; // سعرات كل غرام
  const MACROS = ['protein', 'fat', 'carbs'];
  const DEFAULT_CUP_ML = 250;

  const defaults = {
    gender: 'female',
    birthDate: null,        // 'YYYY-MM-DD' ومنه يُحسب العمر تلقائيًا
    age: 25,                // عمر قديم يُستخدم فقط إذا لم يُدخل تاريخ الميلاد
    height: 165,
    weight: 65,
    activity: 1.55,
    goal: 0,
    targetCalories: null,   // هدف السعرات الذي كتبته أو حسبته (مرجع الرئيسية)
    macroPercents: null,    // null = التوزيع التلقائي الافتراضي
    water: { goalMl: null, unit: 'cups', cupMl: DEFAULT_CUP_ML } // goalMl فارغ = المقترح حسب الوزن
  };

  // يدمج المحفوظ مع الافتراضي (ويحفظ بيانات الإصدارات القديمة)
  const withDefaults = (saved) => ({
    ...defaults,
    ...(saved || {}),
    water: { ...defaults.water, ...((saved && saved.water) || {}) }
  });

  // الحالة في الذاكرة؛ تُحمَّل من IndexedDB عند بدء الصفحة (انظر init)
  let profile = withDefaults();
  let meals = [];
  let ingredients = [];
  let log = [];                  // سجل اليوم (منفصل عن meals)
  let prefs = {};                // تفضيلات الواجهة
  let libraryView = 'cards';     // طريقة عرض وجباتي: 'cards' بطاقات | 'list' قائمة
  let viewEdited = false;        // حتى لا يمسح التحميل المتأخر اختيارًا جديدًا
  let waterMl = 0;               // ماء اليوم بالملّي
  let waterEdited = false;       // حتى لا يمسح التحميل المتأخر ما أُضيف للتو
  let editingMealId = null;       // null = إضافة، غير ذلك = تعديل وجبة
  let editingIngredientId = null; // نفس الفكرة للمكونات
  let profileEdited = false; // حتى لا يمسح التحميل المتأخر بيانات أُدخلت للتو

  const dialog = $('#meal-dialog');
  const ingredientDialog = $('#ingredient-dialog');

  const num = (value) => Number(value) || 0;

  const format = (value) =>
    Math.round(value).toLocaleString('ar-SA');

  // أيقونات بكسلية بأسلوب قطرة الماء (إطار + تعبئة + لمعة)، تدل على كل مغذٍّ.
  // مصدر واحد؛ تُحقن في أي عنصر فيه data-icon. كل أيقونة شبكة حروف:
  // كل حرف = بكسل، والنقطة = فراغ، ولكل أيقونة لوحة ألوان خاصة.
  const PIXEL_GRID = { width: 11, height: 12 }; // شبكة موحدة ليبقى الحجم متناسقًا (٢ بكسل شاشة لكل بكسل)

  function pixelIcon(rows, palette) {
    const offsetX = (PIXEL_GRID.width - rows[0].length) / 2;
    const offsetY = (PIXEL_GRID.height - rows.length) / 2;

    // ندمج البكسلات المتجاورة بنفس اللون في مستطيل واحد
    const rects = rows.map((row, y) =>
      [...row.matchAll(/([A-Za-z])\1*/g)]
        .map((match) => {
          const color = palette[match[0][0]];
          return color
            ? `<rect x="${offsetX + match.index}" y="${offsetY + y}" width="${match[0].length}" height="1" fill="${color}"/>`
            : '';
        })
        .join('')
    ).join('');

    return `<svg class="pixel-icon" viewBox="0 0 ${PIXEL_GRID.width} ${PIXEL_GRID.height}" width="22" height="24" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
  }

  const ICONS = {
    // بروتين: بيضة
    protein: pixelIcon([
      '...GGG...',
      '..GBBBG..',
      '.GBHBBBG.',
      '.GHBBBBG.',
      'GBHBBBBBG',
      'GBBBBBBBG',
      'GBBBBBBBG',
      'GBBBBBBBG',
      '.GBBBBBG.',
      '..GGGGG..'
    ], { G: '#b9783a', B: '#ffe9bf', H: '#ffffff' }),

    // دهون: زجاجة زيت زيتون
    fat: pixelIcon([
      '..GGG..',
      '..GBG..',
      '..GBG..',
      '.GBBBG.',
      'GBBHBBG',
      'GBHBBBG',
      'GBBBBBG',
      'GBLLLBG',
      'GBLLLBG',
      'GBBBBBG',
      'GBBBBBG',
      '.GGGGG.'
    ], { G: '#5f7d2e', B: '#a9c05a', H: '#e0ecb0', L: '#fffbe0' }),

    // كربوهيدرات: سنبلة قمح
    carbs: pixelIcon([
      '....B....',
      '...BHB...',
      '.BB.D.BB.',
      '.BH.D.HB.',
      '..BBDBB..',
      '.BB.D.BB.',
      '.BH.D.HB.',
      '..BBDBB..',
      '....D....',
      '....D....',
      '....D....',
      '....D....'
    ], { B: '#e4b74e', H: '#f6dc8f', D: '#a9781a' }),

    // سعرات: لهب
    flame: pixelIcon([
      '....G....',
      '....GG...',
      '...GOG...',
      '..GOOOG..',
      '..GOOOOG.',
      '.GOOYOOG.',
      '.GOOYYOG.',
      'GOOYYYOOG',
      'GOOYYYOOG',
      'GOOYYYOOG',
      '.GOOOOOG.',
      '..GGGGG..'
    ], { G: '#c2571b', O: '#ff9a3c', Y: '#ffd27a' }),

    // ماء: نفس قطرة شريط الماء
    water: pixelIcon([
      '...G...',
      '...G...',
      '..GBG..',
      '..GBG..',
      '.GBBBG.',
      'GBHBBBG',
      'GBHBBBG',
      'GBBBBBG',
      '.GBBBG.',
      '..GGG..'
    ], { G: '#48cae4', B: '#90e0ef', H: '#caf0f8' })
  };

  function hydrateIcons() {
    document.querySelectorAll('[data-icon]').forEach((element) => {
      const icon = ICONS[element.dataset.icon];
      if (icon) element.innerHTML = icon;
    });
  }

  // أيقونة المكوّن (ثابتة وآمنة للإدراج كـ HTML)
  const SPROUT_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21v-8"/><path d="M12 13c0-4-3-6.5-7-6.5 0 4 2.5 6.5 7 6.5z"/><path d="M12 11c0-3.5 2.6-6 7-6 0 3.8-2.6 6-7 6z"/></svg>';

  // تاريخ اليوم بالتوقيت المحلي: YYYY-MM-DD
  const todayKey = () => dateKeyOf();

  // سطور سجل اليوم فقط
  const todayLog = () => log.filter((entry) => entry.date === todayKey());

  // مقترح الماء: ٣٥ مل لكل كجم، مقرّبًا لأقرب ٥٠ مل (لا يقل عن ١٥٠٠)
  const suggestedWaterMl = () =>
    Math.max(1500, Math.round((num(profile.weight) * 35) / 50) * 50);

  // هدفك المحدد في بياناتي، وإلا المقترح
  const waterGoal = () => (num(profile.water.goalMl) > 0 ? num(profile.water.goalMl) : suggestedWaterMl());

  // حجم الكوب الذي اخترته (يُضاف بزر ＋ في الرئيسية)
  const waterCupMl = () => num(profile.water.cupMl) || DEFAULT_CUP_ML;

  const newId = () => `${Date.now()}-${Math.random()}`;

  // تاريخ ووقت مقروء بالميلادي، مثل: ٢٩ نوفمبر ٢٠٢٦، ٧:٢٤ م
  function formatDateTime(timestamp) {
    if (!timestamp) return '—';

    return new Intl.DateTimeFormat('ar-SA-u-ca-gregory', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    }).format(new Date(timestamp));
  }

  // إشعار المستخدم
  function toast(message) {
    const el = $('#toast');

    if (!el) return;

    el.textContent = message;
    el.classList.add('show');

    clearTimeout(toast.timer);

    toast.timer = setTimeout(() => {
      el.classList.remove('show');
    }, 2300);
  }

  /* ==========================================================
     الأهداف اليومية
     المرجع هو ما اخترته في «بياناتي» (سعرات + نسب المغذيات).
     وإن لم تحدده بعد نحسبه من بياناتك.
     ========================================================== */
  // العمر بالسنوات من تاريخ الميلاد (YYYY-MM-DD) أو null إذا كان غير صالح
  function ageFromBirthDate(birthDate, today = new Date()) {
    if (!birthDate) return null;

    const [year, month, day] = String(birthDate).split('-').map(Number);
    if (!year || !month || !day) return null;

    let age = today.getFullYear() - year;
    const monthNow = today.getMonth() + 1;

    if (monthNow < month || (monthNow === month && today.getDate() < day)) age -= 1;

    return age >= 0 ? age : null;
  }

  // العمر المستخدم في الحساب: من تاريخ الميلاد، وإلا العمر القديم المحفوظ
  const profileAge = (p) => ageFromBirthDate(p.birthDate) ?? (num(p.age) || 25);

  // احتياج السعرات اليومي (معادلة Mifflin-St Jeor) مقرّبًا لأقرب ٥٠
  function calculateCalories(p) {
    const bmr =
      10 * num(p.weight) +
      6.25 * num(p.height) -
      5 * profileAge(p) +
      (p.gender === 'male' ? 5 : -161);

    return Math.max(1200, Math.round((bmr * num(p.activity) + num(p.goal)) / 50) * 50);
  }

  // سعرات اليوم المستهدفة: ما كتبته أو حسبته، وإلا المحسوب من بياناتك
  const targetCalories = () =>
    num(profile.targetCalories) > 0 ? num(profile.targetCalories) : calculateCalories(profile);

  const macroPercents = () => profile.macroPercents ?? DEFAULT_MACRO_PERCENTS;

  // الأهداف اليومية: السعرات + غرامات المغذيات من نسبك
  function goals() {
    const calories = targetCalories();
    const percents = macroPercents();
    const grams = (key) => Math.round((calories * percents[key]) / 100 / MACRO_KCAL[key]);

    return { calories, protein: grams('protein'), fat: grams('fat'), carbs: grams('carbs') };
  }

  // تحديث الواجهة
  function render() {
    const target = goals();

    const totals = todayLog().reduce(
      (sum, meal) => ({
        calories: sum.calories + num(meal.calories),
        protein: sum.protein + num(meal.protein),
        carbs: sum.carbs + num(meal.carbs),
        fat: sum.fat + num(meal.fat)
      }),
      {
        calories: 0,
        protein: 0,
        carbs: 0,
        fat: 0
      }
    );

    // ملخص السعرات
    const calorieGoal = $('#calorie-goal');
    const eaten = $('#eaten');
    const remaining = $('#remaining');
    const calorieBar = $('#calorie-bar');

    if (calorieGoal) calorieGoal.textContent = format(target.calories);
    if (eaten) eaten.textContent = format(totals.calories);

    if (remaining) {
      remaining.textContent = format(
        Math.max(0, target.calories - totals.calories)
      );
    }

    if (calorieBar) {
      calorieBar.style.width =
        `${Math.min(100, totals.calories / target.calories * 100)}%`;
    }

    // ملخص العناصر الغذائية
    for (const key of ['protein', 'carbs', 'fat']) {
      const eatenElement = $(`#${key}-eaten`);
      const goalElement = $(`#${key}-goal`);
      const barElement = $(`#${key}-bar`);

      if (eatenElement) {
        eatenElement.textContent = format(totals[key]);
      }

      if (goalElement) {
        goalElement.textContent = format(target[key]);
      }

      if (barElement) {
        barElement.style.width =
          `${Math.min(100, totals[key] / Math.max(1, target[key]) * 100)}%`;
      }
    }

    // السجل ومكتبة الوجبات والمكونات قوائم مستقلة
    renderLogList();
    renderViewToggle();
    renderMealLibrary();
    renderIngredientLibrary();
    renderWater();
  }

  /* ---------- الماء ---------- */
  function renderWater() {
    const fill = $('#water-fill');
    if (!fill) return; // لسنا في الصفحة الرئيسية

    const goal = waterGoal();
    const percent = Math.min(100, (waterMl / goal) * 100);

    fill.style.width = `${percent}%`;

    const drunk = $('#water-drunk');
    const goalEl = $('#water-goal');
    const track = $('#water-track');
    const minus = $('#water-minus');

    setText('#water-cup-hint', `الكوب ${format(waterCupMl())} مل`);

    if (drunk) drunk.textContent = format(waterMl);
    if (goalEl) goalEl.textContent = format(goal);
    if (track) track.setAttribute('aria-valuenow', String(Math.round(percent)));
    if (minus) minus.disabled = waterMl <= 0;
  }

  async function changeWater(delta) {
    const before = waterMl;

    waterEdited = true;
    waterMl = Math.max(0, waterMl + delta);
    renderWater();

    if (before < waterGoal() && waterMl >= waterGoal()) {
      toast('وصلت لهدف الماء اليوم 💧');
    }

    try {
      await KhafeefDB.saveWater(todayKey(), waterMl);
    } catch (error) {
      console.error('خفيف: تعذر حفظ الماء', error);
      toast('تعذر حفظ الماء على هذا الجهاز');
    }
  }

  /* ---------- القوائم ---------- */
  const macroLine = (item) =>
    `ب ${format1(item.protein)} · ك ${format1(item.carbs)} · د ${format1(item.fat)} غ`;

  const formatTime = (timestamp) =>
    new Intl.DateTimeFormat('ar-SA-u-ca-gregory', { hour: 'numeric', minute: '2-digit' })
      .format(new Date(timestamp));

  function makeButton(className, text, label, handler) {
    const button = document.createElement('button');
    button.className = className;
    button.type = 'button';
    button.textContent = text;
    button.setAttribute('aria-label', label);
    button.addEventListener('click', handler);

    return button;
  }

  function makeChip(kind, label, value) {
    const chip = document.createElement('span');
    chip.className = `chip chip-${kind}`;
    chip.textContent = `${label} ${format1(value)} غ`;

    return chip;
  }

  // تاريخ الإضافة وتاريخ آخر تعديل
  function makeDates(item) {
    const dates = document.createElement('div');
    dates.className = 'item-dates';

    const added = document.createElement('span');
    added.textContent = `أُضيفت: ${formatDateTime(item.createdAt)}`;

    const edited = document.createElement('span');
    edited.textContent = `آخر تعديل: ${formatDateTime(item.updatedAt ?? item.createdAt)}`;

    dates.append(added, edited);

    return dates;
  }

  /* ----------------------------------------------------------
     وجباتي (المكتبة): العرض
     طريقتان لنفس البيانات: بطاقات أو قائمة (الاختيار يُحفظ)
     ---------------------------------------------------------- */

  // ----- أجزاء مشتركة بين البطاقات والقائمة -----
  function makeChips(item) {
    const chips = document.createElement('div');
    chips.className = 'item-chips';
    chips.append(
      makeChip('protein', 'بروتين', item.protein),
      makeChip('fat', 'دهون', item.fat),
      makeChip('carbs', 'كارب', item.carbs)
    );

    return chips;
  }

  // أسماء المكونات وكمياتها (أول max فقط)
  function makeIngredientTags(parts, max) {
    if (!Array.isArray(parts) || !parts.length) return null;

    const tags = document.createElement('div');
    tags.className = 'item-tags';

    parts.slice(0, max).forEach((part) => {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = `${part.name} · ${format(part.grams)} غ`;
      tags.append(tag);
    });

    if (parts.length > max) {
      const more = document.createElement('span');
      more.className = 'tag tag-more';
      more.textContent = `+${format(parts.length - max)}`;
      tags.append(more);
    }

    return tags;
  }

  function makeMealActions(meal) {
    const actions = document.createElement('div');
    actions.className = 'item-actions';
    actions.append(
      makeButton('item-log', '＋ للسجل', `أضف ${meal.name} إلى سجل اليوم`, () => logMeal(meal)),
      makeButton('edit-meal', '✎', `تعديل ${meal.name}`, () => openMealDialog(meal)),
      makeButton('delete-meal', '×', `حذف ${meal.name} من وجباتي`, () => removeMeal(meal))
    );

    return actions;
  }

  function makeIngredientActions(ingredient) {
    const actions = document.createElement('div');
    actions.className = 'item-actions';
    actions.append(
      makeButton('edit-meal', '✎', `تعديل ${ingredient.name}`, () => openIngredientDialog(ingredient)),
      makeButton('delete-meal', '×', `حذف ${ingredient.name}`, () => removeIngredient(ingredient))
    );

    return actions;
  }

  // ----- عرض البطاقات: وجبة -----
  function createMealCard(meal) {
    const card = document.createElement('article');
    card.className = 'item-card';

    const photo = document.createElement('div');
    photo.className = 'item-photo';

    if (meal.image) {
      const image = document.createElement('img');
      image.src = meal.image;
      image.alt = '';
      image.loading = 'lazy';
      photo.append(image);
    } else {
      photo.classList.add('no-image'); // بلا صورة: رأس مضغوط

      const icon = document.createElement('span');
      icon.className = 'item-photo-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = '♨';
      photo.append(icon);
    }

    const kcal = document.createElement('span');
    kcal.className = 'item-kcal';
    kcal.textContent = `${format(meal.calories)} سعرة`;
    photo.append(kcal);

    const body = document.createElement('div');
    body.className = 'item-body';

    const title = document.createElement('h3');
    title.className = 'item-title';
    title.textContent = meal.name;
    body.append(title);

    const description = meal.description || meal.food || '';

    if (description) {
      const text = document.createElement('p');
      text.className = 'item-desc';
      text.textContent = description;
      body.append(text);
    }

    body.append(makeChips(meal));

    const tags = makeIngredientTags(meal.ingredients, 4);
    if (tags) body.append(tags);

    const footer = document.createElement('div');
    footer.className = 'item-footer';
    footer.append(makeDates(meal), makeMealActions(meal));

    card.append(photo, body, footer);

    return card;
  }

  // ----- عرض البطاقات: مكوّن -----
  function createIngredientCard(ingredient) {
    const card = document.createElement('article');
    card.className = 'item-card item-card-ingredient';

    const head = document.createElement('div');
    head.className = 'item-head';

    const bubble = document.createElement('span');
    bubble.className = 'icon-bubble green';
    bubble.setAttribute('aria-hidden', 'true');
    bubble.innerHTML = SPROUT_ICON;

    const titles = document.createElement('div');
    titles.className = 'item-head-titles';

    const title = document.createElement('h3');
    title.className = 'item-title';
    title.textContent = ingredient.name;

    const sub = document.createElement('small');
    sub.textContent = 'القيم لكل ١٠٠ غرام';

    titles.append(title, sub);

    const kcal = document.createElement('span');
    kcal.className = 'item-kcal item-kcal-inline';
    kcal.textContent = `${format(ingredient.calories)} سعرة`;

    head.append(bubble, titles, kcal);

    const body = document.createElement('div');
    body.className = 'item-body';
    body.append(makeChips(ingredient));

    const footer = document.createElement('div');
    footer.className = 'item-footer';
    footer.append(makeDates(ingredient), makeIngredientActions(ingredient));

    card.append(head, body, footer);

    return card;
  }

  // ----- عرض القائمة: صف مرتب لكل عنصر (وجبة أو مكوّن) -----
  function createListItem({ media, mediaClass = '', title, description, tags, item, calories, actions }) {
    const row = document.createElement('article');
    row.className = 'list-item';

    const mediaBox = document.createElement('div');
    mediaBox.className = `list-media ${mediaClass}`.trim();
    mediaBox.setAttribute('aria-hidden', 'true');
    mediaBox.append(media);

    const body = document.createElement('div');
    body.className = 'list-body';

    const heading = document.createElement('h3');
    heading.className = 'list-title';
    heading.textContent = title;
    body.append(heading);

    if (description) {
      const text = document.createElement('p');
      text.className = 'list-desc';
      text.textContent = description;
      body.append(text);
    }

    if (tags) body.append(tags);

    const dates = makeDates(item);
    dates.className = 'list-dates';
    body.append(dates);

    const nutrition = document.createElement('div');
    nutrition.className = 'list-nutrition';

    const kcal = document.createElement('strong');
    kcal.className = 'list-kcal';
    kcal.textContent = `${format(calories)} سعرة`;

    nutrition.append(kcal, makeChips(item));

    row.append(mediaBox, body, nutrition, actions);

    return row;
  }

  function createMealListItem(meal) {
    let media;

    if (meal.image) {
      media = document.createElement('img');
      media.src = meal.image;
      media.alt = '';
      media.loading = 'lazy';
    } else {
      media = document.createElement('span');
      media.textContent = '♨';
    }

    return createListItem({
      media,
      mediaClass: meal.image ? 'has-image' : '',
      title: meal.name,
      description: meal.description || meal.food || '',
      tags: makeIngredientTags(meal.ingredients, 3),
      item: meal,
      calories: meal.calories,
      actions: makeMealActions(meal)
    });
  }

  function createIngredientListItem(ingredient) {
    const media = document.createElement('span');
    media.innerHTML = SPROUT_ICON;

    return createListItem({
      media,
      mediaClass: 'is-ingredient',
      title: ingredient.name,
      description: 'القيم لكل ١٠٠ غرام',
      tags: null,
      item: ingredient,
      calories: ingredient.calories,
      actions: makeIngredientActions(ingredient)
    });
  }

  // ----- رسم القوائم حسب طريقة العرض المختارة -----
  function renderLibraryList(container, items, emptyState, buildCard, buildListItem) {
    if (!container) return; // لسنا في صفحة وجباتي

    const asList = libraryView === 'list';

    container.className = asList ? 'library-list' : 'library-grid';
    container.replaceChildren(...items.map((item) => (asList ? buildListItem(item) : buildCard(item))));

    if (emptyState) emptyState.hidden = items.length > 0;
  }

  function renderMealLibrary() {
    renderLibraryList($('#library-meal-list'), meals, $('#library-meals-empty'),
      createMealCard, createMealListItem);
  }

  function renderIngredientLibrary() {
    renderLibraryList($('#ingredient-list'), ingredients, $('#ingredients-empty'),
      createIngredientCard, createIngredientListItem);
  }

  // أزرار تبديل طريقة العرض
  function renderViewToggle() {
    document.querySelectorAll('[data-view]').forEach((button) => {
      const active = button.dataset.view === libraryView;

      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }

  async function setLibraryView(view) {
    libraryView = view === 'list' ? 'list' : 'cards';
    viewEdited = true;
    prefs = { ...prefs, libraryView };

    renderViewToggle();
    renderMealLibrary();
    renderIngredientLibrary();

    try {
      await KhafeefDB.savePrefs(prefs);
    } catch (error) {
      console.error('خفيف: تعذر حفظ طريقة العرض', error);
    }
  }

  /* ----------------------------------------------------------
     وجباتي (المكتبة): حذف
     ---------------------------------------------------------- */
  // الحذف من وجباتي لا يمس السجل (السجل يحتفظ بنسخته)
  async function removeMeal(meal) {
    let saved = true;

    try {
      await KhafeefDB.deleteMeal(meal.id);
    } catch (error) {
      saved = false;
      console.error('خفيف: تعذر الحذف من التخزين', error);
    }

    meals = meals.filter((item) => item.id !== meal.id);
    render();

    toast(saved ? 'حُذفت الوجبة من وجباتي' : 'حُذفت الوجبة من الشاشة فقط (التخزين غير متاح)');
  }

  async function removeIngredient(ingredient) {
    let saved = true;

    try {
      await KhafeefDB.deleteIngredient(ingredient.id);
    } catch (error) {
      saved = false;
      console.error('خفيف: تعذر الحذف من التخزين', error);
    }

    ingredients = ingredients.filter((item) => item.id !== ingredient.id);
    render();

    toast(saved ? 'تم حذف المكوّن' : 'حُذف المكوّن من الشاشة فقط (التخزين غير متاح)');
  }

  /* ==========================================================
     سجل اليوم (منفصل تمامًا عن مكتبة وجباتي)
     - يقرأ ويكتب في مخزن log فقط
     - لا يعدّل meals أبدًا
     ========================================================== */
  function createLogRow(entry) {
    const row = document.createElement('div');
    row.className = 'meal-row';

    const symbol = document.createElement('span');
    symbol.className = 'meal-symbol';

    if (entry.image) {
      const photo = document.createElement('img');
      photo.src = entry.image;
      photo.alt = '';
      photo.loading = 'lazy';

      symbol.classList.add('has-photo');
      symbol.append(photo);
    } else {
      symbol.textContent = '♨';
    }

    const info = document.createElement('div');
    info.className = 'meal-info';

    const title = document.createElement('strong');
    title.textContent = entry.name;

    const meta = document.createElement('small');
    meta.className = 'log-meta';

    const servings = entry.servings && entry.servings !== 1 ? `${format1(entry.servings)} حصة · ` : '';
    meta.textContent = `${servings}${formatTime(entry.createdAt)}`;

    info.append(title, meta);

    const kcal = document.createElement('div');
    kcal.className = 'meal-kcal';
    kcal.textContent = `${format(entry.calories)} سعرة`;

    const macro = document.createElement('small');
    macro.textContent = macroLine(entry);
    kcal.append(macro);

    const actions = document.createElement('div');
    actions.className = 'meal-actions';
    actions.append(makeButton('delete-meal', '×', `حذف ${entry.name} من السجل`, () => removeLogEntry(entry)));

    row.append(symbol, info, kcal, actions);

    return row;
  }

  function renderLogList() {
    const list = $('#meal-list');
    if (!list) return; // لسنا في الصفحة الرئيسية

    const entries = todayLog();
    list.replaceChildren(...entries.map(createLogRow));

    const empty = $('#empty-state');
    if (empty) empty.hidden = entries.length > 0;
  }

  // تسجيل وجبة في سجل اليوم. أي كائن وجبة (من وجباتي، أو نسخة معدّلة، أو من سجل قديم)
  // يُنسخ نسخًا عميقًا داخل makeLogEntry فلا يتأثر الأصل بأي تعديل لاحق
  async function logMeal(meal, servings = 1) {
    const entry = makeLogEntry(meal, { servings });

    log = [entry, ...log];
    render();

    try {
      await KhafeefDB.saveLogEntry(entry);
      toast('أُضيفت الوجبة إلى سجل اليوم');
    } catch (error) {
      console.error('خفيف: تعذر حفظ السجل', error);
      toast('ظهرت في السجل، لكن تعذر حفظها على هذا الجهاز');
    }
  }

  // الحذف من السجل لا يمس وجباتي
  async function removeLogEntry(entry) {
    let saved = true;

    try {
      await KhafeefDB.deleteLogEntry(entry.id);
    } catch (error) {
      saved = false;
      console.error('خفيف: تعذر الحذف من السجل', error);
    }

    log = log.filter((item) => item.id !== entry.id);
    render();

    toast(saved ? 'حُذفت من سجل اليوم' : 'حُذفت من الشاشة فقط (التخزين غير متاح)');
  }

  // عرض التاريخ
  const todayLabel = $('#today-label');

  if (todayLabel) {
    todayLabel.textContent = new Intl.DateTimeFormat('ar-SA', {
      weekday: 'long',
      day: 'numeric',
      month: 'long'
    }).format(new Date());
  }

  // تهيئة البيانات من IndexedDB
  async function init() {
    try {
      await KhafeefDB.migrateFromLocalStorage();

      const [savedProfile, savedMeals, savedIngredients, savedLog, savedWater, savedPrefs] = await Promise.all([
        KhafeefDB.getProfile(),
        KhafeefDB.getMeals(),
        KhafeefDB.getIngredients(),
        KhafeefDB.getLog(todayKey()),
        KhafeefDB.getWater(todayKey()),
        KhafeefDB.getPrefs()
      ]);

      if (!viewEdited) {
        prefs = savedPrefs || {};
        libraryView = prefs.libraryView === 'list' ? 'list' : 'cards';
      }

      if (!waterEdited) waterMl = savedWater ? savedWater.ml : 0;

      if (!profileEdited) {
        profile = withDefaults(savedProfile);
      }

      // نحتفظ بأي عنصر أُضيف قبل اكتمال التحميل
      const merge = (local, saved) => {
        const ids = new Set(saved.map((item) => item.id));

        return [...local.filter((item) => !ids.has(item.id)), ...saved]
          .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      };

      meals = merge(meals, savedMeals);
      ingredients = merge(ingredients, savedIngredients);
      log = merge(log, savedLog);
    } catch (error) {
      console.error('خفيف: تعذر فتح التخزين', error);
      toast('التخزين غير متاح هنا، ستظهر بياناتك لهذه الجلسة فقط');
    }

    if (!profileEdited) renderProfilePage();
    render();
  }

  hydrateIcons();
  init();

  /* ==========================================================
     بياناتي (صفحة profile.html)
     1) البيانات الشخصية: تُحفظ تلقائيًا، والعمر من تاريخ الميلاد
     2) هدف السعرات + المغذيات الكبرى (نسب وغرامات مترابطة)
     3) هدف الماء: أكواب (بأحجام) أو مل أو لتر مع تحويل تلقائي
     ========================================================== */
  const profileForm = $('#profile-form');

  // الأحدث تعديلًا أولًا: عند تعديل مغذٍّ يبقى الأحدث تعديلًا ثابتًا والأقدم يمتص الفرق
  let macroRecency = [...MACROS];
  let saveTimer = null;

  const format2 = (value) =>
    Number(value).toLocaleString('ar-SA', { maximumFractionDigits: 2 });

  const trimNumber = (value, digits = 1) => String(Math.round(value * 10 ** digits) / 10 ** digits);

  // ----- الحفظ التلقائي -----
  function setSaveStatus(state) {
    const labels = { saving: 'جارٍ الحفظ…', saved: '✓ تم الحفظ تلقائيًا', failed: 'تعذر الحفظ على هذا الجهاز' };
    const element = $('#save-status');

    if (!element) return;

    element.textContent = labels[state] || '';
    element.dataset.state = state;
  }

  async function persistProfile() {
    try {
      await KhafeefDB.saveProfile(profile);
      setSaveStatus('saved');
    } catch (error) {
      console.error('خفيف: تعذر حفظ البيانات', error);
      setSaveStatus('failed');
    }
  }

  function scheduleProfileSave() {
    profileEdited = true;
    setSaveStatus('saving');

    clearTimeout(saveTimer);
    saveTimer = setTimeout(persistProfile, 350);
  }

  // ----- 1) البيانات الشخصية -----
  function renderAge() {
    const output = $('#age-display');
    if (!output) return;

    const age = ageFromBirthDate(profile.birthDate);

    if (profile.birthDate && age === null) {
      output.textContent = 'تاريخ الميلاد غير صحيح';
    } else if (age !== null) {
      output.textContent = `عمرك ${format(age)} سنة`;
    } else if (profile.age) {
      output.textContent = `عمرك المحفوظ سابقًا ${format(profile.age)} سنة، أدخل تاريخ ميلادك ليُحسب تلقائيًا`;
    } else {
      output.textContent = 'أدخل تاريخ ميلادك ليُحسب عمرك تلقائيًا';
    }
  }

  function renderPersonalFields() {
    const fields = {
      gender: profile.gender,
      birthdate: profile.birthDate || '',
      height: profile.height,
      weight: profile.weight,
      activity: String(profile.activity),
      goal: String(profile.goal)
    };

    Object.entries(fields).forEach(([id, value]) => {
      const field = $(`#${id}`);
      if (field && document.activeElement !== field) field.value = value;
    });

    const birth = $('#birthdate');
    if (birth) birth.max = dateKeyOf(); // لا يمكن اختيار تاريخ في المستقبل

    renderAge();
  }

  function readPersonalFields() {
    const positive = (key, raw) => {
      const value = num(raw);
      if (value > 0) profile[key] = value; // نتجاهل الحقل الفارغ أثناء الكتابة
    };

    profile.gender = $('#gender').value;
    profile.birthDate = $('#birthdate').value || null;
    positive('height', $('#height').value);
    positive('weight', $('#weight').value);
    profile.activity = num($('#activity').value) || profile.activity;
    profile.goal = num($('#goal').value);
  }

  function personalError() {
    if (profile.birthDate) {
      const age = ageFromBirthDate(profile.birthDate);
      if (age === null) return 'تاريخ الميلاد غير صحيح.';
    }

    const age = profileAge(profile);

    if (age < 15 || age > 100) return 'العمر لازم يكون بين ١٥ و١٠٠ سنة، تأكد من تاريخ ميلادك.';
    if (profile.height < 120 || profile.height > 230) return 'الطول لازم يكون بين ١٢٠ و٢٣٠ سم.';
    if (profile.weight < 35 || profile.weight > 300) return 'الوزن لازم يكون بين ٣٥ و٣٠٠ كجم.';

    return '';
  }

  function showProfileError(message) {
    const element = $('#profile-error');
    if (!element) return;

    element.textContent = message;
    element.hidden = !message;
  }

  // أي تغيير في البيانات الشخصية: نقرأها ونحدّث المقترحات ونحفظ تلقائيًا
  function onPersonalChange() {
    readPersonalFields();
    showProfileError('');
    renderAge();
    renderTargetEditor();
    renderWaterSettings();
    scheduleProfileSave();
  }

  // ----- 2) هدف السعرات والمغذيات الكبرى -----
  const savedTargetCalories = () => (num(profile.targetCalories) > 0 ? num(profile.targetCalories) : 0);

  function renderMacroEditor() {
    const percents = macroPercents();
    const calories = savedTargetCalories();

    MACROS.forEach((key) => {
      const pctInput = $(`#pct-${key}`);
      const gramInput = $(`#gram-${key}`);
      const segment = $(`#bar-${key}`);
      if (!pctInput || !gramInput) return;

      // لا نغيّر الحقل الذي تكتب فيه الآن
      if (document.activeElement !== pctInput) pctInput.value = trimNumber(percents[key]);

      if (document.activeElement !== gramInput) {
        gramInput.value = calories > 0
          ? String(Math.round((calories * percents[key]) / 100 / MACRO_KCAL[key]))
          : '';
      }

      gramInput.disabled = calories <= 0;
      if (segment) segment.style.width = `${percents[key]}%`;
    });

    const total = MACROS.reduce((sum, key) => sum + percents[key], 0);
    const totalElement = $('#macro-total');

    if (totalElement) {
      totalElement.textContent = `المجموع ${format1(total)}٪`;
      totalElement.classList.toggle('is-off', Math.abs(total - 100) > 0.05);
    }

    const note = $('#macro-note');
    if (note) note.hidden = calories > 0;
  }

  function renderTargetEditor() {
    const field = $('#target-calories');
    if (!field) return;

    if (document.activeElement !== field) field.value = profile.targetCalories ?? '';

    setText('#calories-hint', `المقترح من بياناتك: ${format(calculateCalories(profile))} سعرة`);
    renderMacroEditor();
  }

  // تعديل نسبة مغذٍّ: الأحدث تعديلًا يبقى ثابتًا والأقدم يأخذ الباقي ليكتمل ١٠٠٪
  // مثال: بروتين ٢٥ ثم دهون ١٠ ← الكارب يصير ٦٥ تلقائيًا
  function applyMacroEdit(key, rawPercent) {
    const next = { ...macroPercents() };
    const value = Math.min(100, Math.max(0, round1(rawPercent)));

    macroRecency = [key, ...macroRecency.filter((item) => item !== key)];

    const [keep, balancer] = macroRecency.filter((item) => item !== key);
    const keepValue = round1(Math.min(next[keep], 100 - value));

    next[key] = value;
    next[keep] = keepValue;
    next[balancer] = Math.max(0, round1(100 - value - keepValue));

    profile.macroPercents = next;
  }

  function onMacroPercentInput(key, event) {
    const value = parseFloat(event.target.value);
    if (Number.isNaN(value)) return;

    applyMacroEdit(key, value);
    renderMacroEditor();
    scheduleProfileSave();
  }

  function onMacroGramsInput(key, event) {
    const grams = parseFloat(event.target.value);
    const calories = savedTargetCalories();
    if (Number.isNaN(grams) || calories <= 0) return;

    applyMacroEdit(key, ((grams * MACRO_KCAL[key]) / calories) * 100);
    renderMacroEditor();
    scheduleProfileSave();
  }

  MACROS.forEach((key) => {
    const pctInput = $(`#pct-${key}`);
    const gramInput = $(`#gram-${key}`);

    pctInput?.addEventListener('input', (event) => onMacroPercentInput(key, event));
    gramInput?.addEventListener('input', (event) => onMacroGramsInput(key, event));

    // عند مغادرة الحقل نوحّد عرض القيمة
    pctInput?.addEventListener('blur', renderMacroEditor);
    gramInput?.addEventListener('blur', renderMacroEditor);
  });

  $('#target-calories')?.addEventListener('input', (event) => {
    const value = parseFloat(event.target.value);

    profile.targetCalories = value > 0 ? Math.round(value) : null;
    renderMacroEditor();
    scheduleProfileSave();
  });

  $('#target-calories')?.addEventListener('blur', renderTargetEditor);

  $('#macro-reset')?.addEventListener('click', () => {
    profile.macroPercents = null;
    macroRecency = [...MACROS];

    renderMacroEditor();
    scheduleProfileSave();
    toast('رجع التوزيع التلقائي (٢٥٪ بروتين، ٢٥٪ دهون، ٥٠٪ كارب)');
  });

  // زر «احسب احتياجي اليومي»: يكتب النتيجة في خانة السعرات (وتبقى قابلة للتعديل)
  profileForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    readPersonalFields();

    const error = personalError();
    showProfileError(error);
    if (error) return;

    const calories = calculateCalories(profile);

    profile.targetCalories = calories;
    renderTargetEditor();
    scheduleProfileSave();

    const box = $('.cal-box');
    if (box) {
      box.classList.remove('flash');
      void box.offsetWidth; // لإعادة تشغيل الحركة
      box.classList.add('flash');
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    toast(`احتياجك اليومي ${format(calories)} سعرة، وتقدر تعدّله`);
  });

  profileForm?.addEventListener('input', onPersonalChange);
  profileForm?.addEventListener('change', onPersonalChange);

  // ----- 3) هدف الماء -----
  const WATER_UNITS = { cups: 'كوب', ml: 'مل', l: 'لتر' };

  const mlFromUnit = (value, unit, cupMl) =>
    unit === 'cups' ? value * cupMl : unit === 'l' ? value * 1000 : value;

  const unitFromMl = (ml, unit, cupMl) =>
    unit === 'cups' ? ml / cupMl : unit === 'l' ? ml / 1000 : ml;

  function renderWaterSettings() {
    const input = $('#water-value');
    if (!input) return;

    const unit = WATER_UNITS[profile.water.unit] ? profile.water.unit : 'cups';
    const cupMl = waterCupMl();
    const goalMl = waterGoal();

    document.querySelectorAll('[data-water-unit]').forEach((button) => {
      const active = button.dataset.waterUnit === unit;

      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });

    if (document.activeElement !== input) {
      input.value = trimNumber(unitFromMl(goalMl, unit, cupMl), unit === 'ml' ? 0 : unit === 'l' ? 2 : 1);
    }

    input.step = unit === 'ml' ? '50' : unit === 'l' ? '0.1' : '0.5';
    setText('#water-unit-label', WATER_UNITS[unit]);

    const cupSelect = $('#cup-size');
    if (cupSelect) cupSelect.value = String(cupMl);

    // المكافئات تتحدث تلقائيًا مهما كانت الوحدة المختارة
    setText('#eq-cups', `${format1(goalMl / cupMl)} كوب (${format(cupMl)} مل)`);
    setText('#eq-ml', `${format(goalMl)} مل`);
    setText('#eq-l', `${format2(goalMl / 1000)} لتر`);

    setText('#water-suggest-value', `${format(suggestedWaterMl())} مل`);

    const suggest = $('#water-suggest');
    if (suggest) suggest.hidden = !(num(profile.water.goalMl) > 0);
  }

  function updateWater(change) {
    profile.water = { ...profile.water, ...change };

    renderWaterSettings();
    scheduleProfileSave();
  }

  document.querySelectorAll('[data-water-unit]').forEach((button) => {
    button.addEventListener('click', () => updateWater({ unit: button.dataset.waterUnit }));
  });

  $('#water-value')?.addEventListener('input', (event) => {
    const value = parseFloat(event.target.value);
    if (!(value > 0)) return;

    const ml = Math.round(mlFromUnit(value, profile.water.unit, waterCupMl()));
    updateWater({ goalMl: Math.min(20000, Math.max(100, ml)) });
  });

  $('#water-value')?.addEventListener('blur', renderWaterSettings);

  // تغيير حجم الكوب: كمية الماء (مل) تبقى، وعدد الأكواب يُعاد حسابه
  $('#cup-size')?.addEventListener('change', (event) => {
    updateWater({ cupMl: Number(event.target.value) || DEFAULT_CUP_ML });
  });

  $('#water-suggest')?.addEventListener('click', () => {
    updateWater({ goalMl: null });
    toast('رجع هدف الماء المقترح حسب وزنك');
  });

  function renderProfilePage() {
    renderPersonalFields();
    renderTargetEditor();
    renderWaterSettings();
  }

  /* ---------- النوافذ ---------- */
  // يفتح النافذة؛ إذا كان المتصفح لا يدعم <dialog> نستخدم بديلًا بسيطًا
  function openDialog(element) {
    if (!element || element.open) return;

    if (typeof element.showModal === 'function') {
      element.showModal();
    } else {
      element.setAttribute('open', '');
      element.classList.add('fallback-open');
    }
  }

  function closeDialog(element) {
    if (!element) return;

    if (typeof element.close === 'function') {
      element.close();
    } else {
      element.removeAttribute('open');
      element.classList.remove('fallback-open');
    }
  }

  const setText = (selector, text) => {
    const element = $(selector);
    if (element) element.textContent = text;
  };

  // إغلاق عند الضغط خارج النافذة
  function closeOnOutsideClick(dialogElement) {
    if (!dialogElement) return;

    dialogElement.addEventListener('click', (event) => {
      if (event.target === dialogElement) closeDialog(dialogElement);
    });
  }

  // ----- نافذة الوجبة (إضافة أو تعديل) -----
  // حالة النافذة الحالية
  let mealImage = null;     // صورة الوجبة (data URL) أو null
  let mealIngredients = []; // [{ id, name, grams, calories, protein, carbs, fat }] والقيم لكل ١٠٠ غ
  let legacyTotals = null;  // قيم وجبة قديمة محفوظة بلا مكونات (تبقى كما هي)
  let afterSaveOpenLog = false; // فُتحت النافذة من نافذة السجل؟
  let editorMode = 'library';   // 'library' = حفظ في وجباتي، 'log' = تسجيل نسخة معدّلة في السجل
  let editorSourceId = null;    // معرّف الوجبة الأصلية عند التسجيل (للعلم فقط)

  const round1 = (value) => Math.round(value * 10) / 10;

  const format1 = (value) =>
    Number(value).toLocaleString('ar-SA', { maximumFractionDigits: 1 });

  // ----- القيم الغذائية: تُحسب من المكونات والكمية بالغرام -----
  function mealTotals() {
    if (!mealIngredients.length) {
      return legacyTotals || { calories: 0, protein: 0, carbs: 0, fat: 0 };
    }

    return sumIngredients(mealIngredients);
  }

  function renderMealTotals() {
    const totals = mealTotals();

    setText('#total-calories', format(totals.calories));
    setText('#total-protein', format1(totals.protein));
    setText('#total-fat', format1(totals.fat));
    setText('#total-carbs', format1(totals.carbs));

    const note = $('#totals-note');
    if (note) note.hidden = !(legacyTotals && !mealIngredients.length);
  }

  // ----- المكونات المختارة -----
  function createIngredientRow(item) {
    const row = document.createElement('div');
    row.className = 'ing-row';

    const main = document.createElement('div');
    main.className = 'ing-main';

    const name = document.createElement('strong');
    name.textContent = item.name;

    const per100 = document.createElement('small');
    per100.textContent = `${format(item.calories)} سعرة لكل ١٠٠ غ`;

    main.append(name, per100);

    const gramsBox = document.createElement('div');
    gramsBox.className = 'ing-grams';

    const grams = document.createElement('input');
    grams.type = 'number';
    grams.min = '1';
    grams.max = '10000';
    grams.step = 'any';
    grams.inputMode = 'decimal';
    grams.value = item.grams;
    grams.setAttribute('aria-label', `الكمية بالغرام: ${item.name}`);

    const unit = document.createElement('span');
    unit.textContent = 'غ';

    gramsBox.append(grams, unit);

    const kcal = document.createElement('span');
    kcal.className = 'ing-cal';

    const updateKcal = () => {
      kcal.textContent = `${format((num(item.calories) * num(item.grams)) / 100)} سعرة`;
    };

    updateKcal();

    // تغيير الكمية يحدّث الحساب مباشرة (بدون إعادة رسم الصف حتى لا يضيع المؤشر)
    grams.addEventListener('input', () => {
      item.grams = num(grams.value);
      updateKcal();
      renderMealTotals();
    });

    const remove = document.createElement('button');
    remove.className = 'ing-remove';
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `إزالة ${item.name}`);

    remove.addEventListener('click', () => {
      mealIngredients = mealIngredients.filter((entry) => entry !== item);
      renderSelectedIngredients();
      if (!$('#ingredient-picker')?.hidden) renderPicker();
    });

    row.append(main, gramsBox, kcal, remove);

    return row;
  }

  function renderSelectedIngredients() {
    const box = $('#selected-ingredients');

    if (box) {
      box.replaceChildren(...mealIngredients.map(createIngredientRow));
      box.hidden = mealIngredients.length === 0;
    }

    renderMealTotals();
  }

  function addIngredientToMeal(ingredient) {
    if (mealIngredients.some((item) => item.id === ingredient.id)) {
      toast('هذا المكوّن مضاف بالفعل');
      return;
    }

    mealIngredients.push({
      id: ingredient.id,
      name: ingredient.name,
      grams: 100,
      calories: num(ingredient.calories),
      protein: num(ingredient.protein),
      carbs: num(ingredient.carbs),
      fat: num(ingredient.fat)
    });

    renderSelectedIngredients();
    setPickerOpen(false);
  }

  // ----- قائمة اختيار المكوّن + إضافة مكوّن جديد -----
  function setNewIngredientOpen(open, { focus = false } = {}) {
    const form = $('#new-ingredient-form');
    const toggle = $('#new-ingredient-toggle');

    if (form) form.hidden = !open;
    if (toggle) toggle.setAttribute('aria-expanded', String(open));
    if (open && focus) $('#ni-name')?.focus();
  }

  function clearNewIngredientForm() {
    ['#ni-name', '#ni-calories', '#ni-protein', '#ni-carbs', '#ni-fat'].forEach((selector) => {
      const field = $(selector);
      if (field) field.value = '';
    });
  }

  function renderPicker() {
    const list = $('#picker-list');
    const empty = $('#picker-empty');
    const toggle = $('#new-ingredient-toggle');
    if (!list) return;

    const hasAny = ingredients.length > 0;

    list.hidden = !hasAny;
    if (empty) empty.hidden = hasAny;

    list.replaceChildren(...ingredients.map((ingredient) => {
      const chosen = mealIngredients.some((item) => item.id === ingredient.id);

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'picker-item';
      button.disabled = chosen;

      const name = document.createElement('span');
      name.textContent = chosen ? `✓ ${ingredient.name}` : ingredient.name;

      const info = document.createElement('small');
      info.textContent = `${format(ingredient.calories)} سعرة / ١٠٠ غ`;

      button.append(name, info);
      button.addEventListener('click', () => addIngredientToMeal(ingredient));

      return button;
    }));

    // لا توجد مكونات محفوظة: نفتح نموذج المكوّن الجديد مباشرة (هذا هو الحل)
    if (toggle) toggle.hidden = !hasAny;
    if (!hasAny) setNewIngredientOpen(true);
  }

  function setPickerOpen(open) {
    const picker = $('#ingredient-picker');
    if (!picker) return;

    picker.hidden = !open;
    $('#open-ingredient-picker')?.setAttribute('aria-expanded', String(open));

    if (open) {
      renderPicker();
    } else {
      setNewIngredientOpen(false);
    }
  }

  async function saveNewIngredientFromPicker() {
    const name = $('#ni-name').value.trim();

    if (!name) {
      toast('اكتب اسم المكوّن');
      $('#ni-name').focus();
      return;
    }

    if ($('#ni-calories').value === '') {
      toast('اكتب سعرات المكوّن');
      $('#ni-calories').focus();
      return;
    }

    const now = Date.now();

    const ingredient = {
      id: newId(),
      createdAt: now,
      updatedAt: now,
      name,
      calories: num($('#ni-calories').value),
      protein: num($('#ni-protein').value),
      carbs: num($('#ni-carbs').value),
      fat: num($('#ni-fat').value)
    };

    // يظهر فورًا في مكتبة المكونات ثم يُحفظ
    ingredients = [ingredient, ...ingredients];
    render();

    clearNewIngredientForm();
    addIngredientToMeal(ingredient);

    try {
      await KhafeefDB.saveIngredient(ingredient);
    } catch (error) {
      console.error('خفيف: تعذر حفظ المكوّن', error);
      toast('أُضيف المكوّن للوجبة، لكن تعذر حفظه في مكتبتك');
    }
  }

  // ----- الصورة -----
  function setMealImage(dataUrl) {
    mealImage = dataUrl || null;

    const preview = $('#photo-preview');

    if (preview) {
      if (mealImage) preview.src = mealImage;
      preview.hidden = !mealImage;
    }

    const placeholder = $('#photo-placeholder');
    if (placeholder) placeholder.hidden = !!mealImage;

    const remove = $('#photo-remove');
    if (remove) remove.hidden = !mealImage;

    $('#photo-pick')?.classList.toggle('has-image', !!mealImage);
  }

  // نصغّر الصورة قبل حفظها حتى لا تكبر قاعدة البيانات
  function resizeImage(file, maxSide = 640, quality = 0.82) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const image = new Image();

      image.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement('canvas');

        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));

        const context = canvas.getContext('2d');
        context.fillStyle = '#fff'; // خلفية بيضاء للصور الشفافة
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);

        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };

      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('تعذر قراءة الصورة'));
      };

      image.src = url;
    });
  }

  $('#photo-pick')?.addEventListener('click', () => $('#meal-photo')?.click());
  $('#photo-remove')?.addEventListener('click', () => setMealImage(null));

  $('#meal-photo')?.addEventListener('change', async (event) => {
    const input = event.target;
    const file = input.files && input.files[0];
    if (!file) return;

    try {
      setMealImage(await resizeImage(file));
    } catch (error) {
      console.error('خفيف: تعذر قراءة الصورة', error);
      toast('تعذر قراءة هذه الصورة، جرّب صورة أخرى');
    } finally {
      input.value = ''; // للسماح باختيار نفس الصورة مرة ثانية
    }
  });

  // ----- أزرار المكونات داخل النافذة -----
  $('#open-ingredient-picker')?.addEventListener('click', () => {
    setPickerOpen($('#ingredient-picker').hidden);
  });

  $('#new-ingredient-toggle')?.addEventListener('click', () => {
    setNewIngredientOpen($('#new-ingredient-form').hidden, { focus: true });
  });

  $('#ni-save')?.addEventListener('click', saveNewIngredientFromPicker);

  $('#ni-cancel')?.addEventListener('click', () => {
    clearNewIngredientForm();

    // إذا لا توجد مكونات محفوظة نغلق القائمة كلها، وإلا نطوي النموذج فقط
    if (ingredients.length) {
      setNewIngredientOpen(false);
    } else {
      setPickerOpen(false);
    }
  });

  // زر Enter داخل نموذج المكوّن الجديد يحفظ المكوّن (ولا يحفظ الوجبة)
  $('#new-ingredient-form')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.tagName === 'INPUT') {
      event.preventDefault();
      saveNewIngredientFromPicker();
    }
  });

  // ----- فتح النافذة -----
  // forLog: نعدّل نسخة مستقلة ثم نسجّلها في السجل، ولا نمس وجباتي إطلاقًا
  function openMealDialog(meal = null, { thenLog = false, forLog = false } = {}) {
    if (!dialog) return;

    afterSaveOpenLog = thenLog; // بعد الحفظ نرجع لنافذة السجل (إذا فُتحت منها)
    editorMode = forLog ? 'log' : 'library';
    editorSourceId = forLog && meal ? (meal.id ?? null) : null;

    try {
      const form = $('#meal-form');
      if (form) form.reset();

      editingMealId = !forLog && meal ? meal.id : null;

      // نسخة عميقة: تعديل الحقول هنا لا يلمس الكائن الأصلي
      mealIngredients = deepCopy(meal && Array.isArray(meal.ingredients) ? meal.ingredients : []);

      // وجبة قديمة بلا مكونات: نحافظ على قيمها إلى أن تضيف مكونات
      legacyTotals = meal && !mealIngredients.length
        ? {
            calories: num(meal.calories),
            protein: num(meal.protein),
            carbs: num(meal.carbs),
            fat: num(meal.fat)
          }
        : null;

      if (forLog) {
        setText('#meal-dialog-eyebrow', 'سجل اليوم');
        setText('#meal-dialog-title', 'تعديل قبل التسجيل');
        setText('#meal-submit', 'أضف للسجل');
      } else {
        setText('#meal-dialog-eyebrow', 'مكتبة وجباتي');
        setText('#meal-dialog-title', meal ? 'تعديل وجبة' : 'إضافة وجبة');
        setText('#meal-submit', meal ? 'حفظ التعديلات' : 'حفظ الوجبة');
      }

      const note = $('#editor-note');
      if (note) note.hidden = !forLog;

      setMealImage(meal ? meal.image : null);

      const nameField = $('#meal-name');
      if (nameField) nameField.value = meal ? meal.name : '';

      const descriptionField = $('#meal-description');
      if (descriptionField) descriptionField.value = meal ? (meal.description ?? meal.food ?? '') : '';

      clearNewIngredientForm();
      setPickerOpen(false);
      renderSelectedIngredients();
    } catch (error) {
      console.error('خفيف: تعذر تجهيز نافذة الوجبة', error);
    }

    // نفتح النافذة حتى لو فشل تجهيز الحقول
    try {
      openDialog(dialog);
    } catch (error) {
      console.error('خفيف: تعذر فتح نافذة الوجبة', error);
      toast('تعذر فتح نافذة الوجبة في هذا المتصفح');
    }
  }

  document.querySelectorAll('[data-open-meal]').forEach((button) => {
    button.addEventListener('click', () => openMealDialog());
  });

  document.querySelectorAll('[data-close-meal]').forEach((button) => {
    button.addEventListener('click', () => closeDialog(dialog));
  });

  closeOnOutsideClick(dialog);

  // ما في النافذة الآن (نسخة مستقلة من البيانات)
  function readEditorDraft() {
    return {
      name: $('#meal-name').value.trim(),
      description: $('#meal-description').value.trim(),
      image: mealImage,
      ingredients: deepCopy(mealIngredients).map((item) => ({ ...item, grams: num(item.grams) })),
      ...mealTotals()
    };
  }

  // ----- حفظ الوجبة (في وجباتي) أو تسجيلها (في السجل) -----
  const mealForm = $('#meal-form');

  if (mealForm) {
    mealForm.addEventListener('submit', async (event) => {
      event.preventDefault();

      // السعرات تُحسب من المكونات، فلا بد من مكوّن واحد على الأقل
      if (!mealIngredients.length && !legacyTotals) {
        toast('أضف مكوّنًا واحدًا على الأقل لتُحسب السعرات');
        setPickerOpen(true);
        return;
      }

      if (mealIngredients.some((item) => num(item.grams) <= 0)) {
        toast('اكتب كمية صحيحة (بالغرام) لكل مكوّن');
        return;
      }

      const draft = readEditorDraft();

      // وضع التسجيل: نسجّل النسخة المعدّلة فقط، ووجباتي كما هي
      if (editorMode === 'log') {
        closeDialog(dialog);
        await logMeal({ ...draft, id: editorSourceId }, 1);
        return;
      }

      // وضع وجباتي: إضافة أو تعديل وجبة في المكتبة (لا يُضاف شيء للسجل)
      const now = Date.now();
      const existing = editingMealId ? meals.find((m) => m.id === editingMealId) : null;

      const meal = {
        id: existing ? existing.id : newId(),
        createdAt: existing ? existing.createdAt : now, // تاريخ الإضافة لا يتغير
        updatedAt: now,                                  // تاريخ آخر تعديل
        ...draft
      };

      // نعرض النتيجة فورًا ثم نحفظها، فلا يتعطل التسجيل إذا تأخر التخزين
      meals = existing
        ? meals.map((item) => (item.id === meal.id ? meal : item))
        : [meal, ...meals];

      render();
      closeDialog(dialog);
      editingMealId = null;

      // وجبة جديدة أُنشئت من نافذة السجل: نرجع لها والوجبة مختارة
      if (afterSaveOpenLog && !existing) openLogDialog(meal);
      afterSaveOpenLog = false;

      try {
        await KhafeefDB.saveMeal(meal);
        toast(existing ? 'تم تعديل الوجبة' : 'انحفظت الوجبة في وجباتي');
      } catch (error) {
        console.error('خفيف: تعذر حفظ الوجبة', error);
        toast('ظهرت الوجبة، لكن تعذر حفظها على هذا الجهاز');
      }
    });
  }

  /* ==========================================================
     سجل اليوم: نافذة الإضافة (من وجباتي أو من سجلات سابقة)
     ========================================================== */
  const logDialog = $('#log-dialog');

  let logSource = 'meals';   // 'meals' = وجباتي، 'history' = السجلات السابقة
  let logHistory = [];       // كل سطور السجل (تُحمَّل عند فتح تبويب السجلات السابقة)
  let logSelected = null;    // { key, meal } والوجبة هنا نسخة بقيم الحصة الواحدة

  const logServings = () => Math.max(0, num($('#log-servings')?.value));

  // مربع الحصص والقيم بعد الاختيار
  function renderLogPreview() {
    const box = $('#log-selected');
    if (!box) return;

    box.hidden = !logSelected;

    const valid = !!logSelected && logServings() > 0;
    const submit = $('#log-submit');
    const editFirst = $('#log-edit-first');

    if (submit) submit.disabled = !valid;
    if (editFirst) editFirst.disabled = !valid;

    if (!logSelected) return;

    const servings = logServings();
    const base = perServing(logSelected.meal);

    setText('#log-total-calories', format(base.calories * servings));
    setText('#log-total-protein', format1(base.protein * servings));
    setText('#log-total-fat', format1(base.fat * servings));
    setText('#log-total-carbs', format1(base.carbs * servings));
  }

  function formatDayLabel(dateKey) {
    if (dateKey === todayKey()) return 'اليوم';
    if (dateKey === dateKeyOf(Date.now() - 86400000)) return 'أمس';

    const [year, month, day] = dateKey.split('-').map(Number);

    return new Intl.DateTimeFormat('ar-SA-u-ca-gregory', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
    }).format(new Date(year, month - 1, day));
  }

  function createPickerItem({ key, image, title, subtitle, onSelect }) {
    const selected = !!logSelected && logSelected.key === key;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'log-item';
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));

    const thumb = document.createElement('span');
    thumb.className = 'log-thumb';

    if (image) {
      const photo = document.createElement('img');
      photo.src = image;
      photo.alt = '';
      thumb.append(photo);
    } else {
      thumb.textContent = '♨';
    }

    const text = document.createElement('span');
    text.className = 'log-item-text';

    const name = document.createElement('strong');
    name.textContent = title;

    const info = document.createElement('small');
    info.textContent = subtitle;

    text.append(name, info);
    button.append(thumb, text);
    button.addEventListener('click', onSelect);

    return button;
  }

  function selectLogItem(key, meal, servings = 1) {
    logSelected = { key, meal };

    const field = $('#log-servings');
    if (field) field.value = String(servings);

    renderLogPicker();
    renderLogPreview();
  }

  function renderLogPicker() {
    const list = $('#log-list');
    if (!list) return;

    const fromMeals = logSource === 'meals';
    const source = fromMeals ? meals : logHistory;
    const query = ($('#log-search')?.value || '').trim();
    const matches = source.filter((item) => item.name.includes(query));
    const hasAny = source.length > 0;

    $('#log-search-box').hidden = !hasAny;
    $('#log-empty').hidden = !(fromMeals && !hasAny);
    $('#log-history-empty').hidden = !(!fromMeals && !hasAny);
    $('#log-no-results').hidden = !hasAny || matches.length > 0;
    $('#log-new-meal').hidden = !fromMeals;

    const nodes = [];
    let lastDay = null;

    matches.forEach((item) => {
      if (fromMeals) {
        nodes.push(createPickerItem({
          key: `meal:${item.id}`,
          image: item.image,
          title: item.name,
          subtitle: `${format(item.calories)} سعرة`,
          onSelect: () => selectLogItem(`meal:${item.id}`, deepCopy(item), 1)
        }));

        return;
      }

      // السجلات السابقة: عناوين الأيام بين المجموعات
      if (item.date !== lastDay) {
        lastDay = item.date;

        const heading = document.createElement('div');
        heading.className = 'log-day';
        heading.textContent = formatDayLabel(item.date);
        nodes.push(heading);
      }

      const servings = item.servings && item.servings !== 1 ? ` · ${format1(item.servings)} حصة` : '';

      nodes.push(createPickerItem({
        key: `entry:${item.id}`,
        image: item.image,
        title: item.name,
        subtitle: `${formatTime(item.createdAt)} · ${format(item.calories)} سعرة${servings}`,
        onSelect: () => selectLogItem(`entry:${item.id}`, mealFromLogEntry(item), item.servings || 1)
      }));
    });

    list.hidden = nodes.length === 0;
    list.replaceChildren(...nodes);
  }

  async function loadLogHistory() {
    try {
      logHistory = await KhafeefDB.getAllLog();
    } catch (error) {
      console.error('خفيف: تعذر تحميل السجلات السابقة', error);
      logHistory = [];
    }

    // نحافظ على ما سُجّل في هذه الجلسة ولم يُحفظ بعد
    const ids = new Set(logHistory.map((entry) => entry.id));

    logHistory = [...log.filter((entry) => !ids.has(entry.id)), ...logHistory]
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async function setLogSource(source) {
    logSource = source;
    logSelected = null;

    const search = $('#log-search');
    if (search) search.value = '';

    document.querySelectorAll('[data-source]').forEach((tab) => {
      const active = tab.dataset.source === source;

      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    });

    renderLogPreview();
    if (source === 'history') await loadLogHistory();
    renderLogPicker();
  }

  function openLogDialog(preselected = null) {
    if (!logDialog) return;

    setLogSource('meals');

    if (preselected) selectLogItem(`meal:${preselected.id}`, deepCopy(preselected), 1);

    try {
      openDialog(logDialog);
    } catch (error) {
      console.error('خفيف: تعذر فتح نافذة السجل', error);
      toast('تعذر فتح نافذة السجل في هذا المتصفح');
    }
  }

  document.querySelectorAll('[data-open-log]').forEach((button) => {
    button.addEventListener('click', () => openLogDialog());
  });

  document.querySelectorAll('[data-close-log]').forEach((button) => {
    button.addEventListener('click', () => closeDialog(logDialog));
  });

  document.querySelectorAll('[data-source]').forEach((tab) => {
    tab.addEventListener('click', () => setLogSource(tab.dataset.source));
  });

  closeOnOutsideClick(logDialog);

  $('#log-search')?.addEventListener('input', renderLogPicker);
  $('#log-servings')?.addEventListener('input', renderLogPreview);

  const changeServings = (delta) => {
    const next = Math.max(0.5, Math.round((logServings() + delta) * 2) / 2);
    $('#log-servings').value = String(next);
    renderLogPreview();
  };

  $('#log-servings-minus')?.addEventListener('click', () => changeServings(-0.5));
  $('#log-servings-plus')?.addEventListener('click', () => changeServings(0.5));

  // وجبة جديدة في وجباتي، ثم نرجع هنا
  $('#log-new-meal')?.addEventListener('click', () => {
    closeDialog(logDialog);
    openMealDialog(null, { thenLog: true });
  });

  // تعديل قبل التسجيل: نسخة مستقلة بالكميات الفعلية (الحصص مطبّقة على الكميات)
  $('#log-edit-first')?.addEventListener('click', () => {
    if (!logSelected) return;

    const copy = deepCopy(logSelected.meal);
    const servings = logServings() || 1;

    if (copy.ingredients.length) {
      copy.ingredients.forEach((item) => { item.grams = round1(num(item.grams) * servings); });
    } else {
      copy.calories = Math.round(num(copy.calories) * servings);
      copy.protein = round1(num(copy.protein) * servings);
      copy.carbs = round1(num(copy.carbs) * servings);
      copy.fat = round1(num(copy.fat) * servings);
    }

    closeDialog(logDialog);
    logSelected = null;
    openMealDialog(copy, { forLog: true });
  });

  // تسجيل مباشر (بدون تعديل)
  $('#log-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();

    if (!logSelected || logServings() <= 0) return;

    const meal = logSelected.meal;
    const servings = logServings();

    closeDialog(logDialog);
    logSelected = null;

    await logMeal(meal, servings);
  });

  // ----- أزرار الماء -----
  $('#water-plus')?.addEventListener('click', () => changeWater(waterCupMl()));
  $('#water-minus')?.addEventListener('click', () => changeWater(-waterCupMl()));

  // ----- نافذة المكوّن (إضافة أو تعديل) -----
  function openIngredientDialog(ingredient = null) {
    if (!ingredientDialog) return;

    try {
      const form = $('#ingredient-form');
      if (form) form.reset();

      editingIngredientId = ingredient ? ingredient.id : null;

      setText('#ingredient-dialog-title', ingredient ? 'تعديل مكوّن' : 'إضافة مكوّن');
      setText('#ingredient-submit', ingredient ? 'حفظ التعديلات' : 'حفظ المكوّن');

      if (ingredient) {
        $('#ingredient-name').value = ingredient.name;
        $('#ingredient-calories').value = ingredient.calories;
        $('#ingredient-protein').value = ingredient.protein;
        $('#ingredient-carbs').value = ingredient.carbs;
        $('#ingredient-fat').value = ingredient.fat;
      }
    } catch (error) {
      console.error('خفيف: تعذر تجهيز نافذة المكوّن', error);
    }

    try {
      openDialog(ingredientDialog);
      $('#ingredient-name')?.focus();
    } catch (error) {
      console.error('خفيف: تعذر فتح نافذة المكوّن', error);
      toast('تعذر فتح نافذة المكوّن في هذا المتصفح');
    }
  }

  document.querySelectorAll('[data-open-ingredient]').forEach((button) => {
    button.addEventListener('click', () => openIngredientDialog());
  });

  document.querySelectorAll('[data-close-ingredient]').forEach((button) => {
    button.addEventListener('click', () => closeDialog(ingredientDialog));
  });

  closeOnOutsideClick(ingredientDialog);

  const ingredientForm = $('#ingredient-form');

  if (ingredientForm) {
    ingredientForm.addEventListener('submit', async (event) => {
      event.preventDefault();

      const now = Date.now();
      const existing = editingIngredientId
        ? ingredients.find((i) => i.id === editingIngredientId)
        : null;

      const ingredient = {
        id: existing ? existing.id : newId(),
        createdAt: existing ? existing.createdAt : now,
        updatedAt: now,
        name: $('#ingredient-name').value.trim(),
        calories: num($('#ingredient-calories').value),
        protein: num($('#ingredient-protein').value),
        carbs: num($('#ingredient-carbs').value),
        fat: num($('#ingredient-fat').value)
      };

      ingredients = existing
        ? ingredients.map((item) => (item.id === ingredient.id ? ingredient : item))
        : [ingredient, ...ingredients];

      render();
      closeDialog(ingredientDialog);
      editingIngredientId = null;

      try {
        await KhafeefDB.saveIngredient(ingredient);
        toast(existing ? 'تم تعديل المكوّن' : 'انضاف المكوّن بنجاح');
      } catch (error) {
        console.error('خفيف: تعذر حفظ المكوّن', error);
        toast('ظهر المكوّن، لكن تعذر حفظه على هذا الجهاز');
      }
    });
  }

  // تفعيل رابط الصفحة الحالية
  document.querySelectorAll('.nav-link').forEach((link) => {
    link.addEventListener('click', () => {
      document.querySelectorAll('.nav-link').forEach((item) => {
        item.classList.remove('active');
      });

      link.classList.add('active');
    });
  });

  // تبديل طريقة العرض (بطاقات | قائمة)
  document.querySelectorAll('[data-view]').forEach((button) => {
    button.addEventListener('click', () => setLibraryView(button.dataset.view));
  });

  // التبديل بين قسمي صفحة وجباتي (الوجبات | المكونات)
  const tabs = [...document.querySelectorAll('[data-tab]')];

  if (tabs.length) {
    const activateTab = (name, { focus = false, updateHash = false } = {}) => {
      tabs.forEach((tab) => {
        const isActive = tab.dataset.tab === name;
        const panel = document.getElementById(tab.getAttribute('aria-controls'));

        tab.classList.toggle('active', isActive);
        tab.setAttribute('aria-selected', String(isActive));
        tab.tabIndex = isActive ? 0 : -1;

        if (panel) panel.hidden = !isActive;
        if (isActive && focus) tab.focus();
      });

      // يسمح بفتح القسم مباشرة: meals.html#ingredients
      if (updateHash) history.replaceState(null, '', `#${name}`);
    };

    tabs.forEach((tab) => {
      tab.addEventListener('click', () =>
        activateTab(tab.dataset.tab, { updateHash: true })
      );

      // التنقل بأسهم الكيبورد
      tab.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;

        const other = tabs.find((item) => item !== tab);
        activateTab(other.dataset.tab, { focus: true, updateHash: true });
      });
    });

    const fromHash = location.hash.slice(1);

    activateTab(
      tabs.some((tab) => tab.dataset.tab === fromHash) ? fromHash : tabs[0].dataset.tab
    );
  }
})();