# Промпты для картинок FinServ (ChatGPT / генерация изображений)

Задача: три «брендовые» картинки для плиток-обложек блока «От идеи до портфеля» на главной (ранее «Куда дальше») в духе McKinsey (абстрактные стеклянные 3D-формы), но в нашей палитре и по нашей тематике. Подготовлены ещё три — для будущих разделов («База знаний», «Симулятор», «Учёт расходов»).

## Как пользоваться

1. Откройте **один новый чат** и вставьте сначала **общий блок стиля** (ниже), затем промпт нужной картинки. Все картинки делайте в **одном чате**, чтобы стиль совпал. Если стиль «уплывает» — напишите: «Сохрани тот же стиль, свет, палитру и степень абстракции, как в первой картинке».
2. Формат — **широкий, 16:10** (если выбрать нельзя — 3:2, потом обрезать до 16:10). Нужен размер от 1600×1000 px.
3. Сохраните как JPG, сожмите до **300–450 КБ** (например, через squoosh.app) и назовите точно:
   - `nx-portfolios.jpg` — «Готовые портфели»
   - `nx-screeners.jpg` — «Скринеры»
   - `nx-my.jpg` — «Мой портфель»
   - (на будущее) `nx-learn.jpg`, `nx-simulator.jpg`, `nx-budget.jpg`
4. Положите файлы в папку `web/img/promo/` репозитория (папку создать, если её нет). Сайт сам их подхватит; пока файлов нет, показывается градиентная обложка.
5. На картинке **не должно быть текста, логотипов, людей, валютных знаков и брендов**.

## Палитра (держим в каждом промпте)

| Роль | Цвет |
|---|---|
| Основной тёмный (глубокая тень) | #3F4F5A серо-синий графит |
| Небесный (главный цвет формы) | #95B7D0 |
| Светлый небесный (блики, прозрачность) | #CFDFEA |
| Кремовый фон/свет | #F4F6F8 |
| Тёплый акцент (одна-две точки на картинке) | #EBD3A0 песочно-золотой |
| Мягкий коралловый (очень малая доля) | #E39A92 |

Картинка должна быть **пастельной и спокойной**, без насыщенного ярко-синего, неона и контрастных фиолетовых вспышек.

## Общий блок стиля (вставляется перед каждым промптом)

```
Create a premium abstract 3D render for a finance website, in the style of
contemporary consulting-firm art direction: translucent glass and soft-gloss
ceramic forms, smooth rounded geometry, subtle refraction and thin bright edge
highlights, studio lighting with a gentle top-left key light, soft shadows,
shallow depth of field, ultra clean, high detail, 8k look.

Strict color palette, pastel and muted: slate blue-grey #3F4F5A for deep
shadows, soft sky blue #95B7D0 as the main color of the forms, pale blue
#CFDFEA for highlights and glass transparency, off-white cream #F4F6F8 as the
background glow. Use very small accents of sand-gold #EBD3A0 (one or two
highlights only) and a trace of soft coral #E39A92 on a single edge. No neon,
no saturated royal blue, no purple, no black.

Composition: wide 16:10 landscape, the main object slightly off-center, plenty
of calm negative space on one side. No text, no letters, no numbers, no logos,
no currency symbols, no people, no hands, no real-world brands, no watermark.
```

## Картинка 1. «Готовые портфели» → `nx-portfolios.jpg`

Смысл: набор стратегий как слоистая структура; аналог «веера стеклянных панелей» у McKinsey.

```
[общий блок стиля]

Subject: a fan of tall rounded glass slabs standing in a row and slightly
rotated, like a stack of arches or the pages of a book seen from the side. Each
slab is a different height and a slightly different tint of sky blue, with
bright thin edge highlights where the glass is thickest. The slabs overlap and
refract each other, creating soft layered gradients from pale blue to slate
blue. A faint sand-gold glow appears on the edge of the tallest slab. Soft
cream background with a light reflective floor. Calm, ordered, confident
mood. Represents a set of ready-made investment portfolios.
```

## Картинка 2. «Скринеры» → `nx-screeners.jpg`

Смысл: фильтр, отбор, поиск; кольцо-линза, сквозь которую проходят сферы.

```
[общий блок стиля]

Subject: a large thick glass ring (like a lens or a monocle frame) floating at
a slight angle, with a smooth bevel and bright edge refraction. Small matte
spheres of different sizes in sky blue, pale blue and cream pass through and
cluster around the ring; behind the ring they appear sharper and slightly
brighter, as if sorted or filtered. One tiny sphere in sand-gold stands out
among them. Soft depth of field, cream background with a gentle blue gradient
glow. Precise, analytical, light mood. Represents screening and filtering
many securities.
```

## Картинка 3. «Мой портфель» → `nx-my.jpg`

Смысл: личное, собранное и надёжное; стеклянная чаша со слоями.

```
[общий блок стиля]

Subject: a smooth rounded glass bowl or dome sitting on a soft pale surface,
holding several stacked layers of rounded discs and orbs in sky blue, pale blue
and slate blue, arranged like a balanced portfolio of different assets. A thin
bright rim light runs along the glass edge, with faint reflections of the
layers on the surface. One small disc in sand-gold, one tiny spot of soft
coral. Warm cream background glow, gentle shadows. Safe, personal, organized
mood. Represents a personal investment portfolio.
```

## Для будущих разделов (по желанию)

### «База знаний» → `nx-learn.jpg`

```
[общий блок стиля]

Subject: a stack of thick rounded glass plates, shifted slightly sideways like a
pile of pages or books, with a soft glowing edge showing layers of pale blue
and sky blue. A thin sand-gold line runs along the edge of the top plate. Calm
negative space on the right. Represents learning and knowledge.
```

### «Симулятор инвестиций» → `nx-simulator.jpg`

```
[общий блок стиля]

Subject: a smooth glass ribbon rising in a gentle S-curve from lower left to
upper right, translucent with bright thin edges, in sky blue fading to pale
blue; small glass spheres sit along the ribbon like marks on a timeline. One
tiny sand-gold sphere at the highest point. Represents time and growth
simulation.
```

### «Учёт расходов» → `nx-budget.jpg`

```
[общий блок стиля]

Subject: a row of rounded glass pillars of different heights standing like a
soft bar chart, each filled with a slightly different pastel tint of sky blue,
pale blue and slate blue, one pillar with a hint of soft coral. Gentle
reflections on a cream floor, calm negative space above. Represents a
household budget and categories of spending.
```

## Если результат не устраивает

| Проблема | Что дописать в чат |
|---|---|
| Слишком яркий синий, неон | «Сделай цвета заметно более пастельными и приглушёнными, без насыщенного синего, только мои hex-цвета.» |
| Слишком «технично» или тёмно | «Сделай картинку светлее, больше кремового фона и мягких бликов, меньше тёмных теней.» |
| Появились надписи/цифры | «Убери любые буквы, цифры и символы, картинка должна быть без текста.» |
| Не хватает свободного места | «Сдвинь главный объект влево и оставь справа больше пустого спокойного фона.» |
| Стиль не совпал с первой картинкой | «Сохрани тот же стиль, свет, палитру, степень абстракции и материал, как в первой картинке.» |

Права: сгенерированные ChatGPT картинки можно использовать на своём сайте (проверьте текущие условия сервиса). Сохраните историю чата или промпт рядом с файлом на случай вопросов.
