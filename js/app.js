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

    // كل سجلات الماء (لعلامات التقويم في صفحة السجلات)
    function getAllWater() {
      return transact(STORE_WATER, 'readonly', (tx, setResult) => {
        tx.objectStore(STORE_WATER).getAll().onsuccess = (event) => {
          setResult(event.target.result || []);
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
      getAllWater,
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
  /* ==========================================================
     وحدات القياس للمكونات
     - القيم الغذائية تُخزَّن داخليًا لكل ١٠٠ غ (المرجع الذي تُحسب منه كل الوجبات)
     - لكل مكوّن «معيار»: كمية + وحدة (مثل ١ حبة) والقيم الغذائية لها
     - ولكل وحدة وزنها بالجرام (ملعقة كبيرة = ١٤ غ مثلًا) وتختلف حسب نوع المكوّن
     ========================================================== */
  const MEASURES = {
    g:     { name: 'جرام',        short: 'غ',        step: 10 },
    ml:    { name: 'مل',          short: 'مل',       step: 10 },
    piece: { name: 'حبة',         short: 'حبة',      step: 1 },
    slice: { name: 'شريحة',       short: 'شريحة',    step: 1 },
    tsp:   { name: 'ملعقة صغيرة', short: 'ملعقة ص',  step: 0.5 },
    tbsp:  { name: 'ملعقة كبيرة', short: 'ملعقة ك',  step: 0.5 },
    cup:   { name: 'كوب',         short: 'كوب',      step: 0.25 }
  };

  // وزن الوحدة بالجرام عند إضافتها يدويًا (قابل للتعديل)
  const DEFAULT_UNIT_GRAMS = { ml: 1, piece: 50, slice: 30, tsp: 5, tbsp: 15, cup: 200 };

  // أنواع المكونات: تحدد الوحدات المتاحة ووزنها التقريبي، والمعيار الافتراضي
  const INGREDIENT_TYPES = {
    general: { name: 'عام',                       units: {},                                    std: { unit: 'g',     amount: 100 } },
    egg:     { name: 'بيض ومعدودات',              units: { piece: 50 },                         std: { unit: 'piece', amount: 1 } },
    fruit:   { name: 'فواكه وخضار',               units: { piece: 120, cup: 150 },              std: { unit: 'piece', amount: 1 } },
    grain:   { name: 'أرز وشوفان ودقيق',          units: { cup: 185, tbsp: 15, tsp: 5 },        std: { unit: 'g',     amount: 100 } },
    bread:   { name: 'خبز',                       units: { slice: 30, piece: 60 },              std: { unit: 'slice', amount: 1 } },
    meat:    { name: 'لحوم ودواجن وأسماك',        units: { piece: 100 },                        std: { unit: 'g',     amount: 100 } },
    liquid:  { name: 'سوائل (حليب، عصير)',        units: { ml: 1, cup: 240, tbsp: 15, tsp: 5 }, std: { unit: 'ml',    amount: 100 } },
    oil:     { name: 'زيوت وسمن',                 units: { tbsp: 14, tsp: 5, ml: 0.92 },        std: { unit: 'tbsp',  amount: 1 } },
    nuts:    { name: 'مكسرات وبذور',              units: { tbsp: 10, cup: 140 },                std: { unit: 'g',     amount: 30 } },
    spread:  { name: 'عسل ومربى وطحينة',          units: { tbsp: 20, tsp: 7 },                  std: { unit: 'tbsp',  amount: 1 } }
  };

  const round2 = (value) => Math.round(value * 100) / 100;

  // وزن الوحدة الواحدة بالجرام (الجرام = ١ دائمًا)
  const gramsPerUnit = (units, unit) => (unit === 'g' ? 1 : Number(units?.[unit]) || 0);

  // الوحدات المتاحة لمكوّن: الجرام + ما عُرّف له وزنه (بترتيب ثابت)
  const availableUnits = (units) =>
    Object.keys(MEASURES).filter((key) => key === 'g' || Number(units?.[key]) > 0);

  // المعيار المحفوظ للمكوّن مع قيمه الغذائية لتلك الكمية (والمكوّن القديم = ١٠٠ غ)
  function ingredientStandard(ingredient) {
    const units = ingredient.units || {};
    const valid = availableUnits(units).includes(ingredient.stdUnit) && Number(ingredient.stdAmount) > 0;
    const unit = valid ? ingredient.stdUnit : 'g';
    const amount = valid ? Number(ingredient.stdAmount) : 100;
    const grams = amount * gramsPerUnit(units, unit);
    const factor = grams / 100;

    return {
      unit,
      amount,
      grams,
      calories: num(ingredient.calories) * factor,
      protein: num(ingredient.protein) * factor,
      carbs: num(ingredient.carbs) * factor,
      fat: num(ingredient.fat) * factor
    };
  }

  // «١ حبة (٥٠ غ)» أو «١٠٠ غ»
  function amountLabel(amount, unit, grams) {
    const base = `${format2(amount)} ${MEASURES[unit]?.short ?? 'غ'}`;
    return unit && unit !== 'g' ? `${base} (${format2(grams)} غ)` : base;
  }

  const standardLabel = (std) => amountLabel(std.amount, std.unit, std.grams);

  // كمية مكوّن داخل وجبة (قد تكون قديمة بلا وحدة)
  const partLabel = (part) =>
    part.unit && part.unit !== 'g' && MEASURES[part.unit]
      ? `${format2(part.amount)} ${MEASURES[part.unit].short}`
      : `${format2(part.grams)} غ`;

  function makeUnitChip(unit, pressed, onClick) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'unit-chip';
    chip.textContent = MEASURES[unit].short;
    chip.title = MEASURES[unit].name;
    chip.setAttribute('aria-pressed', String(pressed));
    chip.addEventListener('click', onClick);

    return chip;
  }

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
    renderHistoryPage();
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
      tag.textContent = `${part.name} · ${partLabel(part)}`;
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

    const std = ingredientStandard(ingredient);

    const sub = document.createElement('small');
    sub.textContent = `المعيار: ${standardLabel(std)}`;

    titles.append(title, sub);

    const kcal = document.createElement('span');
    kcal.className = 'item-kcal item-kcal-inline';
    kcal.textContent = `${format(std.calories)} سعرة`;

    head.append(bubble, titles, kcal);

    const body = document.createElement('div');
    body.className = 'item-body';
    body.append(makeChips(std));

    const footer = document.createElement('div');
    footer.className = 'item-footer';
    footer.append(makeDates(ingredient), makeIngredientActions(ingredient));

    card.append(head, body, footer);

    return card;
  }

  // ----- عرض القائمة: صف مرتب لكل عنصر (وجبة أو مكوّن) -----
  function createListItem({ media, mediaClass = '', title, description, tags, item, nutrition = item, calories, actions }) {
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

    const nutritionBox = document.createElement('div');
    nutritionBox.className = 'list-nutrition';

    const kcal = document.createElement('strong');
    kcal.className = 'list-kcal';
    kcal.textContent = `${format(calories)} سعرة`;

    nutritionBox.append(kcal, makeChips(nutrition));

    row.append(mediaBox, body, nutritionBox, actions);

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

    const std = ingredientStandard(ingredient);

    return createListItem({
      media,
      mediaClass: 'is-ingredient',
      title: ingredient.name,
      description: `المعيار: ${standardLabel(std)}`,
      tags: null,
      item: ingredient,
      nutrition: std,
      calories: std.calories,
      actions: makeIngredientActions(ingredient)
    });
  }

  // بحث بالاسم: يتجاهل التشكيل واختلاف الهمزات والتاء المربوطة
  const normalizeText = (value) => String(value || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .trim();

  const filterByName = (items, query) => {
    const q = normalizeText(query);
    return q ? items.filter((item) => normalizeText(item.name).includes(q)) : items;
  };

  // ----- رسم القوائم حسب طريقة العرض المختارة -----
  function renderLibraryList(container, items, emptyState, buildCard, buildListItem) {
    if (!container) return; // لسنا في صفحة وجباتي

    const asList = libraryView === 'list';

    container.className = asList ? 'library-list' : 'library-grid';
    container.replaceChildren(...items.map((item) => (asList ? buildListItem(item) : buildCard(item))));

    if (emptyState) emptyState.hidden = items.length > 0;
  }

  function renderSearchableLibrary(list, search, items, emptyState, noResults, buildCard, buildListItem) {
    const box = $(`#${search}-box`);
    const query = $(`#${search}`)?.value || '';
    const matches = filterByName(items, query);

    renderLibraryList($(list), matches, emptyState, buildCard, buildListItem);

    if (emptyState) emptyState.hidden = items.length > 0; // الفارغ فعليًا فقط، لا نتيجة بحث
    if (box) box.hidden = items.length === 0;

    const message = $(noResults);
    if (message) message.hidden = items.length === 0 || matches.length > 0;
  }

  function renderMealLibrary() {
    renderSearchableLibrary('#library-meal-list', 'meal-search', meals, $('#library-meals-empty'),
      '#meal-no-results', createMealCard, createMealListItem);
  }

  function renderIngredientLibrary() {
    renderSearchableLibrary('#ingredient-list', 'ingredient-search', ingredients, $('#ingredients-empty'),
      '#ingredient-no-results', createIngredientCard, createIngredientListItem);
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
  // editable: يضيف زر تعديل (يُستخدم في صفحة السجلات)
  function createLogRow(entry, { editable = false } = {}) {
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
    if (editable) {
      actions.append(makeButton('edit-meal', '✎', `تعديل ${entry.name}`, () => openEntryEditor(entry)));
    }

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
  // يحوّل وجبة بقيم الحصة الواحدة إلى الكميات الفعلية (الحصص تُطبَّق على الكمية والوزن)
  function scaleMealToServings(meal, servings) {
    if (meal.ingredients.length) {
      meal.ingredients.forEach((item) => {
        item.grams = round2(num(item.grams) * servings);
        if (item.amount !== undefined) item.amount = round2(num(item.amount) * servings);
      });

      Object.assign(meal, sumIngredients(meal.ingredients));
    } else {
      meal.calories = Math.round(num(meal.calories) * servings);
      meal.protein = round1(num(meal.protein) * servings);
      meal.carbs = round1(num(meal.carbs) * servings);
      meal.fat = round1(num(meal.fat) * servings);
    }
  }

  // وقت اليوم الحالي على تاريخ محدد (لتسجيل وجبة في يوم سابق بوقت منطقي)
  function timestampOnDate(dateKey) {
    if (!dateKey || dateKey === todayKey()) return Date.now();

    const [year, month, day] = dateKey.split('-').map(Number);
    const now = new Date();

    return new Date(year, month - 1, day, now.getHours(), now.getMinutes(), now.getSeconds()).getTime();
  }

  // date: يوم التسجيل (الافتراضي اليوم)
  async function logMeal(meal, servings = 1, date = null) {
    const day = date || todayKey();
    const entry = makeLogEntry(meal, { servings, date: day, createdAt: timestampOnDate(day) });

    log = [entry, ...log];
    render();

    try {
      await KhafeefDB.saveLogEntry(entry);
      toast(day === todayKey() ? 'أُضيفت الوجبة إلى سجل اليوم' : 'أُضيفت الوجبة إلى سجل ذلك اليوم');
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

      // صفحة السجلات تحتاج كل الأيام (لا اليوم فقط) لتعليم التقويم
      if (historyPageActive) {
        const [allLog, waterRows] = await Promise.all([KhafeefDB.getAllLog(), KhafeefDB.getAllWater()]);

        log = merge(log, allLog);
        allWater = new Map(waterRows.map((row) => [row.date, row.ml]));
      }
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

  /* ==========================================================
     التقويم (يُستخدم في صفحة السجلات وفي نافذة «السجلات السابقة»)
     ========================================================== */
  const WEEKDAYS = ['أحد', 'اثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'];

  // تقويم شهري: الأيام التي فيها بيانات تظهر بنقاط (وجبات / ماء)، والأيام المستقبلية معطّلة
  function createCalendar({ selected = null, getMarks = () => ({}), onSelect = () => {}, compact = false } = {}) {
    const root = document.createElement('div');
    root.className = compact ? 'calendar compact' : 'calendar';

    const start = selected || todayKey();
    let year = Number(start.slice(0, 4));
    let month = Number(start.slice(5, 7)) - 1; // 0 إلى 11
    let selectedKey = selected;

    const pad = (value) => String(value).padStart(2, '0');
    const titleFormat = new Intl.DateTimeFormat('ar-SA-u-ca-gregory', { month: 'long', year: 'numeric' });
    const fullFormat = new Intl.DateTimeFormat('ar-SA-u-ca-gregory', { dateStyle: 'full' });

    function shiftMonth(delta) {
      const moved = new Date(year, month + delta, 1);

      year = moved.getFullYear();
      month = moved.getMonth();
      draw();
    }

    function draw() {
      const today = todayKey();
      const marks = getMarks();
      const daysInMonth = new Date(year, month + 1, 0).getDate();
      const leadingBlanks = new Date(year, month, 1).getDay(); // الأحد = 0
      const atCurrentMonth = `${year}-${pad(month + 1)}` >= today.slice(0, 7);

      // الرأس: السابق ← الشهر والسنة ← التالي
      const previous = makeButton('cal-nav', '›', 'الشهر السابق', () => shiftMonth(-1));
      const next = makeButton('cal-nav', '‹', 'الشهر التالي', () => shiftMonth(1));
      next.disabled = atCurrentMonth;

      const title = document.createElement('strong');
      title.className = 'cal-title';
      title.textContent = titleFormat.format(new Date(year, month, 1));

      const head = document.createElement('div');
      head.className = 'cal-head';
      head.append(previous, title, next);

      const weekdays = document.createElement('div');
      weekdays.className = 'cal-weekdays';
      weekdays.setAttribute('aria-hidden', 'true');
      WEEKDAYS.forEach((name) => {
        const cell = document.createElement('span');
        cell.textContent = name;
        weekdays.append(cell);
      });

      const grid = document.createElement('div');
      grid.className = 'cal-grid';

      for (let i = 0; i < leadingBlanks; i += 1) {
        const blank = document.createElement('span');
        blank.className = 'cal-blank';
        grid.append(blank);
      }

      for (let day = 1; day <= daysInMonth; day += 1) {
        const key = `${year}-${pad(month + 1)}-${pad(day)}`;
        const mark = marks[key] || {};

        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'cal-day';
        cell.dataset.date = key;
        cell.disabled = key > today;
        cell.classList.toggle('is-today', key === today);
        cell.classList.toggle('is-selected', key === selectedKey);
        cell.setAttribute('aria-pressed', String(key === selectedKey));
        cell.setAttribute('aria-label', fullFormat.format(new Date(year, month, day)));

        const number = document.createElement('span');
        number.textContent = format(day);
        cell.append(number);

        if (mark.meals || mark.water) {
          const dots = document.createElement('span');
          dots.className = 'cal-dots';

          if (mark.meals) dots.append(Object.assign(document.createElement('i'), { className: 'cal-dot meal' }));
          if (mark.water) dots.append(Object.assign(document.createElement('i'), { className: 'cal-dot water' }));

          cell.append(dots);
        }

        cell.addEventListener('click', () => {
          selectedKey = key;
          draw();
          onSelect(key);
        });

        grid.append(cell);
      }

      root.replaceChildren(head, weekdays, grid);
    }

    // تحديد يوم (أو null لإلغاء التحديد) مع الانتقال لشهره
    function setSelected(key) {
      selectedKey = key;

      if (key) {
        year = Number(key.slice(0, 4));
        month = Number(key.slice(5, 7)) - 1;
      }

      draw();
    }

    draw();

    return { element: root, setSelected, refresh: draw };
  }

  /* ==========================================================
     السجلات (صفحة history.html): اختر يومًا من التقويم
     فتظهر وجباته وماؤه ومجموع سعراته وغيرها، وتقدر تعدّلها
     ========================================================== */
  const historyPageActive = !!$('#history-day');

  let historyDate = todayKey();
  let allWater = new Map(); // التاريخ ← الماء بالمل (لكل الأيام)

  const entriesOf = (date) =>
    log.filter((entry) => entry.date === date).sort((a, b) => b.createdAt - a.createdAt);

  const dayWater = (date) => (date === todayKey() ? waterMl : allWater.get(date) || 0);

  const addMark = (marks, date, kind) => {
    marks[date] = { ...(marks[date] || {}), [kind]: true };
  };

  function historyMarks() {
    const marks = {};

    log.forEach((entry) => addMark(marks, entry.date, 'meals'));
    allWater.forEach((ml, date) => { if (ml > 0) addMark(marks, date, 'water'); });
    if (waterMl > 0) addMark(marks, todayKey(), 'water');

    return marks;
  }

  const formatDayLong = (dateKey) => {
    const [year, month, day] = dateKey.split('-').map(Number);

    return new Intl.DateTimeFormat('ar-SA-u-ca-gregory', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
    }).format(new Date(year, month - 1, day));
  };

  const historyCalendar = historyPageActive
    ? createCalendar({
        selected: historyDate,
        getMarks: historyMarks,
        onSelect: (key) => {
          historyDate = key;
          renderHistoryPage();
        }
      })
    : null;

  if (historyCalendar) $('#history-calendar').append(historyCalendar.element);

  function renderHistoryPage() {
    if (!historyPageActive) return;

    const date = historyDate;
    const entries = entriesOf(date);
    const goal = goals();

    const totals = entries.reduce(
      (sum, entry) => ({
        calories: sum.calories + num(entry.calories),
        protein: sum.protein + num(entry.protein),
        carbs: sum.carbs + num(entry.carbs),
        fat: sum.fat + num(entry.fat)
      }),
      { calories: 0, protein: 0, carbs: 0, fat: 0 }
    );

    // العنوان
    setText('#day-title', formatDayLong(date));
    setText('#day-eyebrow', date === todayKey() ? 'سجل اليوم' : 'سجل سابق');
    $('#day-chip').hidden = date !== todayKey();

    // السعرات والمغذيات
    setText('#day-calories', format(totals.calories));
    setText('#day-goal', format(goal.calories));

    const bar = $('#day-cal-bar');
    if (bar) {
      bar.style.width = `${Math.min(100, (totals.calories / Math.max(1, goal.calories)) * 100)}%`;
      bar.classList.toggle('over', totals.calories > goal.calories);
    }

    $('#day-macros').replaceChildren(
      makeChip('protein', 'بروتين', totals.protein),
      makeChip('fat', 'دهون', totals.fat),
      makeChip('carbs', 'كارب', totals.carbs)
    );

    // الماء
    const water = dayWater(date);
    const waterGoalMl = waterGoal();
    const input = $('#day-water-input');

    $('#day-water-fill').style.width = `${Math.min(100, (water / Math.max(1, waterGoalMl)) * 100)}%`;
    if (input && document.activeElement !== input) input.value = String(water);

    setText('#day-water-eq',
      `${format1(water / waterCupMl())} كوب · ${format2(water / 1000)} لتر · الهدف ${format(waterGoalMl)} مل`);
    $('#day-water-minus').disabled = water <= 0;

    // وجبات اليوم
    $('#day-meals').replaceChildren(...entries.map((entry) => createLogRow(entry, { editable: true })));
    $('#day-empty').hidden = entries.length > 0;

    historyCalendar.refresh();
  }

  // تعديل ماء يوم (اليوم أو سابق)
  async function setDayWater(ml) {
    const value = Math.max(0, Math.round(ml));

    if (historyDate === todayKey()) {
      waterMl = value;
      waterEdited = true;
    } else {
      allWater.set(historyDate, value);
    }

    renderHistoryPage();

    try {
      await KhafeefDB.saveWater(historyDate, value);
    } catch (error) {
      console.error('خفيف: تعذر حفظ الماء', error);
      toast('تعذر حفظ الماء على هذا الجهاز');
    }
  }

  $('#day-water-plus')?.addEventListener('click', () => setDayWater(dayWater(historyDate) + waterCupMl()));
  $('#day-water-minus')?.addEventListener('click', () => setDayWater(dayWater(historyDate) - waterCupMl()));

  $('#day-water-input')?.addEventListener('input', (event) => {
    const value = parseFloat(event.target.value);
    if (value >= 0) setDayWater(value);
  });

  $('#day-water-input')?.addEventListener('blur', renderHistoryPage);

  // إضافة وجبة إلى اليوم المعروض (حتى لو كان يومًا سابقًا)
  $('#day-add')?.addEventListener('click', () => openLogDialog(null, { date: historyDate }));

  // تعديل سطر في السجل: يفتح المحرر بالكميات الفعلية (الحصص مطبّقة) ويحفظ في نفس السطر
  function openEntryEditor(entry) {
    const meal = mealFromLogEntry(entry);

    scaleMealToServings(meal, Number(entry.servings) > 0 ? Number(entry.servings) : 1);
    openMealDialog(meal, { entryId: entry.id });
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

  /* ==========================================================
     نموذج المكوّن: الاسم + المعيار (كمية ووحدة وقيمها الغذائية) + النوع ووحدات القياس
     نموذج واحد يُستخدم في نافذة المكوّن وفي إضافة مكوّن سريع داخل نافذة الوجبة
     ========================================================== */
  function buildIngredientForm(prefix, { advancedOpen = true } = {}) {
    const root = document.createElement('div');
    root.className = 'ing-form';

    const typeOptions = Object.entries(INGREDIENT_TYPES)
      .map(([key, type]) => `<option value="${key}">${type.name}</option>`)
      .join('');

    root.innerHTML = `
      <label>اسم المكوّن
        <input id="${prefix}-name" type="text" placeholder="مثال: بيض" maxlength="60" autocomplete="off">
      </label>

      <div class="std-box">
        <div class="std-head">
          <strong>المعيار</strong>
          <small>اكتب الكمية والقيم الغذائية لها. عند اختيار المكوّن في وجبة تظهر هذه القيم تلقائيًا وتقدر تعدّل الكمية.</small>
        </div>

        <div class="std-qty">
          <div class="qty-stepper">
            <button id="${prefix}-std-minus" class="stepper-btn" type="button" aria-label="إنقاص الكمية">−</button>
            <input id="${prefix}-std-amount" type="number" min="0" step="any" inputmode="decimal" aria-label="الكمية المعيارية">
            <button id="${prefix}-std-plus" class="stepper-btn" type="button" aria-label="زيادة الكمية">＋</button>
          </div>
          <span id="${prefix}-std-label" class="std-label"></span>
          <div id="${prefix}-std-units" class="unit-chips" role="group" aria-label="وحدة القياس"></div>
        </div>

        <div class="form-row">
          <label>السعرات <span>سعرة</span>
            <input id="${prefix}-calories" type="number" min="0" step="any" inputmode="decimal">
          </label>
          <label>البروتين <span>غ</span>
            <input id="${prefix}-protein" type="number" min="0" step="any" inputmode="decimal">
          </label>
        </div>
        <div class="form-row">
          <label>الكربوهيدرات <span>غ</span>
            <input id="${prefix}-carbs" type="number" min="0" step="any" inputmode="decimal">
          </label>
          <label>الدهون <span>غ</span>
            <input id="${prefix}-fat" type="number" min="0" step="any" inputmode="decimal">
          </label>
        </div>

        <p id="${prefix}-preview" class="ing-preview"></p>
      </div>

      <details class="ing-advanced"${advancedOpen ? ' open' : ''}>
        <summary>نوع المكوّن ووحدات القياس</summary>
        <label>نوع المكوّن
          <select id="${prefix}-type">${typeOptions}</select>
        </label>
        <div id="${prefix}-units" class="units-editor"></div>
        <select id="${prefix}-add-unit" class="add-unit" aria-label="إضافة وحدة قياس"></select>
      </details>
    `;

    const part = (suffix) => root.querySelector(`#${prefix}-${suffix}`);
    const VALUE_KEYS = ['calories', 'protein', 'carbs', 'fat'];

    // الحالة الحالية للنموذج
    let type = 'general';
    let units = {};     // وزن كل وحدة بالجرام (بدون الجرام)
    let stdUnit = 'g';
    let stdAmount = 100;

    const stdGrams = () => num(stdAmount) * gramsPerUnit(units, stdUnit);

    const readValues = () => Object.fromEntries(VALUE_KEYS.map((key) => {
      const raw = part(key).value;
      return [key, raw === '' ? null : Number(raw)];
    }));

    // ما سيُحفظ فعليًا: القيم لكل ١٠٠ غ
    function refreshPreview() {
      const grams = stdGrams();
      const values = readValues();
      const output = part('preview');

      if (!(grams > 0) || values.calories === null) {
        output.textContent = 'اكتب القيم الغذائية للكمية المعيارية لتُحفظ كمعيار.';
        return;
      }

      const factor = 100 / grams;

      output.textContent =
        `تُحفظ لكل ١٠٠ غ: ${format2(values.calories * factor)} سعرة · ` +
        `بروتين ${format2((values.protein ?? 0) * factor)} · ` +
        `كارب ${format2((values.carbs ?? 0) * factor)} · ` +
        `دهون ${format2((values.fat ?? 0) * factor)} غ`;
    }

    function renderStandard() {
      const input = part('std-amount');
      if (document.activeElement !== input) input.value = trimNumber(stdAmount, 2);

      part('std-label').textContent = MEASURES[stdUnit].name;

      const available = availableUnits(units);
      const chips = part('std-units');

      chips.replaceChildren(...available.map((unit) =>
        makeUnitChip(unit, unit === stdUnit, () => switchStdUnit(unit))
      ));
      chips.hidden = available.length < 2;

      refreshPreview();
    }

    // تغيير وحدة المعيار: الوزن يبقى ثابتًا والكمية تُحوَّل
    function switchStdUnit(unit) {
      const grams = stdGrams();

      stdUnit = unit;
      stdAmount = round2(grams / (gramsPerUnit(units, unit) || 1));
      renderStandard();
    }

    function renderUnitsEditor() {
      const box = part('units');
      const keys = Object.keys(MEASURES).filter((key) => key !== 'g' && Number(units[key]) > 0);

      box.replaceChildren(...keys.map((key) => {
        const row = document.createElement('div');
        row.className = 'unit-row';

        const label = document.createElement('span');
        label.className = 'unit-name';
        label.textContent = `١ ${MEASURES[key].name} =`;

        const weight = document.createElement('input');
        weight.type = 'number';
        weight.min = '0';
        weight.step = 'any';
        weight.inputMode = 'decimal';
        weight.value = trimNumber(units[key], 2);
        weight.setAttribute('aria-label', `وزن ${MEASURES[key].name} بالجرام`);

        const grams = document.createElement('span');
        grams.textContent = 'غ';

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'ing-remove';
        remove.textContent = '×';
        remove.setAttribute('aria-label', `حذف وحدة ${MEASURES[key].name}`);

        weight.addEventListener('input', () => {
          const value = parseFloat(weight.value);
          if (!(value > 0)) return;

          units[key] = value;
          renderStandard();
        });

        remove.addEventListener('click', () => removeUnit(key));

        row.append(label, weight, grams, remove);

        return row;
      }));

      box.hidden = keys.length === 0;

      // قائمة إضافة وحدة (ما لم يُضف بعد)
      const select = part('add-unit');
      const rest = Object.keys(MEASURES).filter((key) => key !== 'g' && !(Number(units[key]) > 0));

      select.replaceChildren(
        new Option('＋ أضف وحدة قياس…', ''),
        ...rest.map((key) => new Option(MEASURES[key].name, key))
      );
      select.hidden = rest.length === 0;
    }

    function removeUnit(key) {
      if (stdUnit === key) switchStdUnit('g'); // نحتفظ بالمعيار بالجرام

      delete units[key];
      renderUnitsEditor();
      renderStandard();
    }

    // تغيير النوع: وحدات النوع تحل محل الحالية
    function applyType(nextType) {
      const preset = INGREDIENT_TYPES[nextType] || INGREDIENT_TYPES.general;
      const hasValues = VALUE_KEYS.some((key) => part(key).value !== '');
      const grams = stdGrams();

      type = nextType in INGREDIENT_TYPES ? nextType : 'general';
      units = { ...preset.units };

      if (!hasValues) {
        // لم تكتب قيمًا بعد: نستخدم المعيار المناسب للنوع (مثلًا ١ حبة للبيض)
        stdUnit = preset.std.unit;
        stdAmount = preset.std.amount;
      } else if (!availableUnits(units).includes(stdUnit)) {
        // كتبت قيمًا: لا نغيّر معناها، فنحوّل المعيار إلى الجرام بنفس الوزن
        stdUnit = 'g';
        stdAmount = round2(grams);
      }

      part('type').value = type;
      renderUnitsEditor();
      renderStandard();
    }

    function clear() {
      part('name').value = '';
      VALUE_KEYS.forEach((key) => { part(key).value = ''; });

      type = 'general';
      units = {};
      stdUnit = 'g';
      stdAmount = 100;

      part('type').value = type;
      renderUnitsEditor();
      renderStandard();
    }

    function fill(ingredient) {
      clear();
      if (!ingredient) return;

      type = ingredient.type in INGREDIENT_TYPES ? ingredient.type : 'general';
      units = Object.fromEntries(
        Object.entries(ingredient.units || {}).filter(([key, value]) => key in MEASURES && key !== 'g' && Number(value) > 0)
      );

      const std = ingredientStandard({ ...ingredient, units });

      stdUnit = std.unit;
      stdAmount = std.amount;

      part('name').value = ingredient.name;
      part('type').value = type;

      // القيم المعروضة للكمية المعيارية (المخزّن لكل ١٠٠ غ)
      VALUE_KEYS.forEach((key) => { part(key).value = trimNumber(std[key], 2); });

      renderUnitsEditor();
      renderStandard();
    }

    // يرجّع { ingredient } أو { error, field } لعرض الرسالة والتركيز على الحقل
    function read() {
      const name = part('name').value.trim();

      if (!name) return { error: 'اكتب اسم المكوّن', field: `${prefix}-name` };

      const values = readValues();

      if (values.calories === null || !(values.calories >= 0)) {
        return { error: 'اكتب سعرات المكوّن للكمية المعيارية', field: `${prefix}-calories` };
      }

      const amount = Number(part('std-amount').value);

      if (!(amount > 0)) return { error: 'اكتب الكمية المعيارية', field: `${prefix}-std-amount` };

      const grams = amount * gramsPerUnit(units, stdUnit);

      if (!(grams > 0)) return { error: 'وزن وحدة القياس لازم يكون أكبر من صفر', field: `${prefix}-std-amount` };

      const per100 = (value) => round2(((value ?? 0) * 100) / grams);

      return {
        ingredient: {
          name,
          type,
          units: { ...units },
          stdUnit,
          stdAmount: amount,
          calories: per100(values.calories),
          protein: per100(values.protein),
          carbs: per100(values.carbs),
          fat: per100(values.fat)
        }
      };
    }

    // ----- أحداث -----
    part('type').addEventListener('change', (event) => applyType(event.target.value));

    part('std-amount').addEventListener('input', (event) => {
      stdAmount = num(event.target.value);
      part('std-label').textContent = MEASURES[stdUnit].name;
      refreshPreview();
    });

    part('std-amount').addEventListener('blur', renderStandard);

    const nudgeStd = (direction) => {
      stdAmount = Math.max(0, round2(num(stdAmount) + direction * MEASURES[stdUnit].step));
      renderStandard();
    };

    part('std-minus').addEventListener('click', () => nudgeStd(-1));
    part('std-plus').addEventListener('click', () => nudgeStd(1));

    VALUE_KEYS.forEach((key) => part(key).addEventListener('input', refreshPreview));

    part('add-unit').addEventListener('change', (event) => {
      const key = event.target.value;
      if (!key) return;

      units[key] = INGREDIENT_TYPES[type].units[key] ?? DEFAULT_UNIT_GRAMS[key];
      renderUnitsEditor();
      renderStandard();
    });

    clear();

    return { element: root, fill, clear, read };
  }

  // ----- نافذة الوجبة (إضافة أو تعديل) -----
  // حالة النافذة الحالية
  let mealImage = null;     // صورة الوجبة (data URL) أو null
  let mealIngredients = []; // [{ id, name, grams, calories, protein, carbs, fat }] والقيم لكل ١٠٠ غ
  let legacyTotals = null;  // قيم وجبة قديمة محفوظة بلا مكونات (تبقى كما هي)
  let afterSaveOpenLog = false; // فُتحت النافذة من نافذة السجل؟
  let editorMode = 'library';   // 'library' = حفظ في وجباتي، 'log' = تسجيل نسخة معدّلة، 'entry' = تعديل سطر في السجل
  let editingEntryId = null;    // سطر السجل الذي يُعدَّل (وضع entry)
  let editorLogDate = null;     // يوم التسجيل في وضع log (null = اليوم)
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
  // مكوّن قديم (بلا وحدة): يُعرض بالجرام
  function normalizeMeasures(item) {
    item.units = item.units || {};

    if (!availableUnits(item.units).includes(item.unit)) {
      item.unit = 'g';
      item.amount = round2(num(item.grams));
    } else if (!(Number(item.amount) >= 0)) {
      item.amount = round2(num(item.grams) / (gramsPerUnit(item.units, item.unit) || 1));
    }
  }

  function createIngredientRow(item) {
    normalizeMeasures(item);

    const row = document.createElement('div');
    row.className = 'ing-row';

    // السطر الأول: الاسم + إزالة
    const top = document.createElement('div');
    top.className = 'ing-top';

    const main = document.createElement('div');
    main.className = 'ing-main';

    const name = document.createElement('strong');
    name.textContent = item.name;

    const per100 = document.createElement('small');
    per100.textContent = `${format(item.calories)} سعرة لكل ١٠٠ غ`;

    main.append(name, per100);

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

    top.append(main, remove);

    // السطر الثاني: الكمية (مع − و ＋) + أزرار اختيار وحدة القياس
    const controls = document.createElement('div');
    controls.className = 'ing-controls';

    const stepper = document.createElement('div');
    stepper.className = 'ing-grams';

    const minus = document.createElement('button');
    minus.type = 'button';
    minus.className = 'stepper-btn';
    minus.textContent = '−';
    minus.setAttribute('aria-label', `إنقاص ${item.name}`);

    const amount = document.createElement('input');
    amount.type = 'number';
    amount.min = '0';
    amount.step = 'any';
    amount.inputMode = 'decimal';
    amount.value = trimNumber(item.amount, 2);
    amount.setAttribute('aria-label', `كمية ${item.name}`);

    const plus = document.createElement('button');
    plus.type = 'button';
    plus.className = 'stepper-btn';
    plus.textContent = '＋';
    plus.setAttribute('aria-label', `زيادة ${item.name}`);

    stepper.append(minus, amount, plus);

    const chips = document.createElement('div');
    chips.className = 'unit-chips';
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'وحدة القياس');

    controls.append(stepper, chips);

    // السطر الثالث: المكافئ بالجرام + سعرات هذه الكمية
    const foot = document.createElement('div');
    foot.className = 'ing-foot';

    const equivalent = document.createElement('span');
    equivalent.className = 'ing-eq';

    const kcal = document.createElement('span');
    kcal.className = 'ing-cal';

    foot.append(equivalent, kcal);

    // يحسب الوزن والقيم من الكمية والوحدة (بدون إعادة رسم الصف حتى لا يضيع المؤشر)
    const sync = () => {
      item.grams = round2(num(item.amount) * gramsPerUnit(item.units, item.unit));
      equivalent.textContent = item.unit !== 'g' ? `≈ ${format2(item.grams)} غ` : '';
      kcal.textContent = `${format((num(item.calories) * num(item.grams)) / 100)} سعرة`;
      renderMealTotals();
    };

    const renderChips = () => {
      const units = availableUnits(item.units);

      chips.replaceChildren(...units.map((unit) =>
        makeUnitChip(unit, unit === item.unit, () => switchUnit(unit))
      ));
      chips.hidden = units.length < 2; // بالجرام فقط: لا حاجة للأزرار
    };

    // تغيير الوحدة: الوزن يبقى ثابتًا والكمية تُحوَّل (٥٠ غ = ١ حبة)
    const switchUnit = (unit) => {
      item.unit = unit;
      item.amount = round2(num(item.grams) / (gramsPerUnit(item.units, unit) || 1));
      amount.value = trimNumber(item.amount, 2);

      renderChips();
      sync();
    };

    const nudge = (direction) => {
      const step = MEASURES[item.unit].step;

      item.amount = Math.max(0, round2(num(item.amount) + direction * step));
      amount.value = trimNumber(item.amount, 2);
      sync();
    };

    amount.addEventListener('input', () => {
      item.amount = num(amount.value);
      sync();
    });

    minus.addEventListener('click', () => nudge(-1));
    plus.addEventListener('click', () => nudge(1));

    renderChips();
    sync();

    row.append(top, controls, foot);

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

  // الكمية الافتراضية عند الاختيار = معيار المكوّن (مثل ١ حبة)، وتقدر تعدّلها بعدها
  function addIngredientToMeal(ingredient) {
    if (mealIngredients.some((item) => item.id === ingredient.id)) {
      toast('هذا المكوّن مضاف بالفعل');
      return;
    }

    const std = ingredientStandard(ingredient);

    mealIngredients.push({
      id: ingredient.id,
      name: ingredient.name,
      units: { ...(ingredient.units || {}) },
      unit: std.unit,
      amount: std.amount,
      grams: round2(std.grams),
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
    inlineIngredientForm?.clear();
  }

  function renderPicker() {
    const list = $('#picker-list');
    const empty = $('#picker-empty');
    const toggle = $('#new-ingredient-toggle');
    if (!list) return;

    const hasAny = ingredients.length > 0;

    list.hidden = !hasAny;
    if (empty) empty.hidden = hasAny;

    const matches = filterByName(ingredients, $('#picker-search')?.value);

    const searchBox = $('#picker-search-box');
    if (searchBox) searchBox.hidden = !hasAny;

    const noResults = $('#picker-no-results');
    if (noResults) noResults.hidden = !hasAny || matches.length > 0;

    list.replaceChildren(...matches.map((ingredient) => {
      const chosen = mealIngredients.some((item) => item.id === ingredient.id);

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'picker-item';
      button.disabled = chosen;

      const name = document.createElement('span');
      name.textContent = chosen ? `✓ ${ingredient.name}` : ingredient.name;

      const std = ingredientStandard(ingredient);

      const info = document.createElement('small');
      info.textContent = `${standardLabel(std)} · ${format(std.calories)} سعرة`;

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
      const search = $('#picker-search');
      if (search) search.value = '';
      renderPicker();
    } else {
      setNewIngredientOpen(false);
    }
  }

  async function saveNewIngredientFromPicker() {
    const result = inlineIngredientForm.read();

    if (result.error) {
      toast(result.error);
      $(`#${result.field}`)?.focus();
      return;
    }

    const now = Date.now();

    const ingredient = {
      id: newId(),
      createdAt: now,
      updatedAt: now,
      ...result.ingredient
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
  // نموذج المكوّن الجديد: نفس النموذج المشترك (الخيارات المتقدمة مطوية)
  const inlineIngredientForm = $('#new-ingredient-form')
    ? buildIngredientForm('ni', { advancedOpen: false })
    : null;

  if (inlineIngredientForm) $('#new-ingredient-form').prepend(inlineIngredientForm.element);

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
  function openMealDialog(meal = null, { thenLog = false, forLog = false, entryId = null, date = null } = {}) {
    if (!dialog) return;

    afterSaveOpenLog = thenLog; // بعد الحفظ نرجع لنافذة السجل (إذا فُتحت منها)
    editorMode = entryId ? 'entry' : forLog ? 'log' : 'library';
    editingEntryId = entryId;
    editorLogDate = forLog ? date : null;
    editorSourceId = (forLog || entryId) && meal ? (meal.id ?? null) : null;

    try {
      const form = $('#meal-form');
      if (form) form.reset();

      editingMealId = !forLog && !entryId && meal ? meal.id : null;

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

      if (entryId) {
        const entry = log.find((item) => item.id === entryId);

        setText('#meal-dialog-eyebrow', `سجل ${entry ? formatDayLabel(entry.date) : ''}`);
        setText('#meal-dialog-title', 'تعديل السجل');
        setText('#meal-submit', 'حفظ التعديل');
        setText('#editor-note', 'تعديل هذا السطر في السجل فقط، ولا يغيّر الوجبة الأصلية في وجباتي.');
      } else if (forLog) {
        setText('#meal-dialog-eyebrow', date ? `سجل ${formatDayLabel(date)}` : 'سجل اليوم');
        setText('#meal-dialog-title', 'تعديل قبل التسجيل');
        setText('#meal-submit', 'أضف للسجل');
        setText('#editor-note', 'هذه نسخة مستقلة: أي تعديل هنا لا يغيّر الوجبة الأصلية في وجباتي ولا السجلات القديمة.');
      } else {
        setText('#meal-dialog-eyebrow', 'مكتبة وجباتي');
        setText('#meal-dialog-title', meal ? 'تعديل وجبة' : 'إضافة وجبة');
        setText('#meal-submit', meal ? 'حفظ التعديلات' : 'حفظ الوجبة');
      }

      const note = $('#editor-note');
      if (note) note.hidden = !(forLog || entryId);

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
        await logMeal({ ...draft, id: editorSourceId }, 1, editorLogDate);
        return;
      }

      // وضع تعديل سطر في السجل: نحدّث السطر نفسه (نفس اليوم ونفس وقت الإضافة)
      if (editorMode === 'entry') {
        const entry = log.find((item) => item.id === editingEntryId);

        closeDialog(dialog);
        editingEntryId = null;
        if (!entry) return;

        const updated = {
          ...makeLogEntry({ ...draft, id: entry.mealId }, {
            servings: 1,
            id: entry.id,
            date: entry.date,
            createdAt: entry.createdAt
          }),
          updatedAt: Date.now()
        };

        log = log.map((item) => (item.id === updated.id ? updated : item));
        render();

        try {
          await KhafeefDB.saveLogEntry(updated);
          toast('تم تعديل السجل');
        } catch (error) {
          console.error('خفيف: تعذر حفظ تعديل السجل', error);
          toast('تعدّل السطر، لكن تعذر حفظه على هذا الجهاز');
        }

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
      if (afterSaveOpenLog && !existing) openLogDialog(meal, { date: logTargetDate });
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
  let logTargetDate = null;  // يوم التسجيل: null = اليوم، أو يوم سابق (من صفحة السجلات)
  let logHistoryDate = null; // يوم مختار من التقويم لتصفية السجلات السابقة

  // تقويم لتصفية السجلات السابقة بيوم محدد (الضغط على اليوم المختار مرة ثانية يلغيه)
  const logCalendar = $('#log-calendar')
    ? createCalendar({
        compact: true,
        getMarks: () => {
          const marks = {};
          logHistory.forEach((entry) => addMark(marks, entry.date, 'meals'));
          return marks;
        },
        onSelect: (key) => {
          logHistoryDate = logHistoryDate === key ? null : key;
          if (!logHistoryDate) logCalendar.setSelected(null);

          logSelected = null;
          renderLogPreview();
          renderLogPicker();
        }
      })
    : null;

  if (logCalendar) $('#log-calendar').append(logCalendar.element);

  $('#log-day-clear')?.addEventListener('click', () => {
    logHistoryDate = null;
    logCalendar?.setSelected(null);
    renderLogPicker();
  });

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
    const everything = fromMeals ? meals : logHistory;
    const source = !fromMeals && logHistoryDate
      ? everything.filter((item) => item.date === logHistoryDate)
      : everything;
    const query = ($('#log-search')?.value || '').trim();
    const matches = source.filter((item) => item.name.includes(query));
    const hasAny = everything.length > 0;

    // رسالة «لا نتائج» تختلف إذا اخترت يومًا فارغًا
    setText('#log-no-results', logHistoryDate && !source.length
      ? 'ما فيه وجبات مسجلة في هذا اليوم.'
      : 'ما لقينا وجبة بهذا الاسم.');

    const dayLabel = $('#log-day-label');
    if (dayLabel) dayLabel.textContent = logHistoryDate ? formatDayLabel(logHistoryDate) : 'كل الأيام';

    const clearDay = $('#log-day-clear');
    if (clearDay) clearDay.hidden = !logHistoryDate;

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

    logHistoryDate = null;
    logCalendar?.setSelected(null);

    const calendarBox = $('#log-calendar-box');
    if (calendarBox) calendarBox.hidden = source !== 'history';

    renderLogPreview();
    if (source === 'history') await loadLogHistory();
    logCalendar?.refresh();
    renderLogPicker();
  }

  function openLogDialog(preselected = null, { date = null } = {}) {
    if (!logDialog) return;

    logTargetDate = date;
    setText('#log-dialog-eyebrow', date ? `سجل ${formatDayLabel(date)}` : 'سجل اليوم');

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

  // البحث في وجباتي ومكوناتها وفي قائمة مكونات نافذة الوجبة
  $('#meal-search')?.addEventListener('input', renderMealLibrary);
  $('#ingredient-search')?.addEventListener('input', renderIngredientLibrary);
  $('#picker-search')?.addEventListener('input', renderPicker);
  $('#log-servings')?.addEventListener('input', renderLogPreview);

  const changeServings = (delta) => {
    const next = Math.max(0.1, Math.round((logServings() + delta) * 100) / 100);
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
    scaleMealToServings(copy, logServings() || 1);

    closeDialog(logDialog);
    logSelected = null;
    openMealDialog(copy, { forLog: true, date: logTargetDate });
  });

  // تسجيل مباشر (بدون تعديل)
  $('#log-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();

    if (!logSelected || logServings() <= 0) return;

    const meal = logSelected.meal;
    const servings = logServings();

    closeDialog(logDialog);
    logSelected = null;

    await logMeal(meal, servings, logTargetDate);
  });

  // ----- أزرار الماء -----
  $('#water-plus')?.addEventListener('click', () => changeWater(waterCupMl()));
  $('#water-minus')?.addEventListener('click', () => changeWater(-waterCupMl()));

  // إضافة كمية تكتبها (مل) على ما سجّلته: ١٠٠ ثم كتبت ٣٠ وضغطت إضافة = ١٣٠
  // الأزرار ＋ و − (كوب) تبقى كما هي
  function addTypedWater() {
    const input = $('#water-input');
    const value = parseFloat(input.value);

    if (!(value > 0)) {
      toast('اكتب كمية الماء بالمل ثم اضغط إضافة');
      input.focus();
      return;
    }

    const amount = Math.min(value, 20000);

    input.value = '';
    toast(`أُضيف ${format(amount)} مل`);
    changeWater(amount);
  }

  $('#water-add')?.addEventListener('click', addTypedWater);

  $('#water-input')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addTypedWater();
    }
  });

  // ----- نافذة المكوّن (إضافة أو تعديل) -----
  const ingredientBuilder = $('#ingredient-fields') ? buildIngredientForm('ingredient') : null;

  if (ingredientBuilder) $('#ingredient-fields').append(ingredientBuilder.element);

  function openIngredientDialog(ingredient = null) {
    if (!ingredientDialog) return;

    try {
      editingIngredientId = ingredient ? ingredient.id : null;

      setText('#ingredient-dialog-title', ingredient ? 'تعديل مكوّن' : 'إضافة مكوّن');
      setText('#ingredient-submit', ingredient ? 'حفظ التعديلات' : 'حفظ المكوّن');

      ingredientBuilder.fill(ingredient);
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

      const result = ingredientBuilder.read();

      if (result.error) {
        toast(result.error);
        $(`#${result.field}`)?.focus();
        return;
      }

      const now = Date.now();
      const existing = editingIngredientId
        ? ingredients.find((i) => i.id === editingIngredientId)
        : null;

      const ingredient = {
        id: existing ? existing.id : newId(),
        createdAt: existing ? existing.createdAt : now,
        updatedAt: now,
        ...result.ingredient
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
  // قائمة الجوال (برجر): تفتح وتغلق بالزر، وتغلق بالضغط خارجها أو Escape
  const menuToggle = $('.menu-toggle');
  const mainNav = $('#main-nav');

  if (menuToggle && mainNav) {
    const setMenu = (open) => {
      mainNav.classList.toggle('open', open);
      menuToggle.setAttribute('aria-expanded', String(open));
    };

    menuToggle.addEventListener('click', () => setMenu(!mainNav.classList.contains('open')));
    document.addEventListener('click', (event) => { if (!event.target.closest('.topbar')) setMenu(false); });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') setMenu(false); });
    window.matchMedia('(min-width: 621px)').addEventListener('change', (event) => { if (event.matches) setMenu(false); });
  }

})();