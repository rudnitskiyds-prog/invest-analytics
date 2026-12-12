// Русские названия секторов T-Invest (как SECTOR_LABELS в core/data/public_data.py); неизвестные — как есть.
// Отдельный файл без импортов: screener.js и issuers.js импортируют друг друга через него без цикла.
export const SECTOR_LABELS = {
  financial: 'Финансы', energy: 'Энергетика', materials: 'Сырьё', industrials: 'Промышленность',
  utilities: 'Электроэнергетика', telecom: 'Телеком', it: 'ИТ', consumer: 'Потребительский',
  health_care: 'Здравоохранение', real_estate: 'Недвижимость', other: 'Другое', ecomaterials: 'Экоматериалы',
  green_energy: 'Зелёная энергетика', green_buildings: 'Зелёное строительство', electrocars: 'Электромобили',
};
