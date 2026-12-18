# Выпуск KinoWatch для Samsung

Это порядок выпуска Samsung Tizen порта. Исторические `homebrew/` и
`webos-meta/` унаследованы из KPuppy; Samsung релиз не использует LG IPK
и не обновляет feed или репозиторий darkpal/KPuppy.

## Подготовка (`0.3.0` и последующие выпуски)

1. Обновите числовую версию синхронно в `package.json`, `package-lock.json`,
   `tizen-meta/config.xml` (сохраняя `id="KinoWatch1.App"`, `package="KinoWatch1"`
   и `required_version="5.5"` неизменными) и пользовательской документации.
2. Выполните полный локальный прогон проверок:
   ```powershell
   npm.cmd ci
   npm.cmd run lint
   npm.cmd run lint:css
   npx.cmd tsc --noEmit
   npm.cmd run test:run
   npm.cmd run build
   npm.cmd run verify:bundle
   git diff --check
   ```
3. На Windows выполните `npm.cmd run release:prepare` (или с `-CommitSha <7-hex>`
   для нерелизных CI-сборок).

Последняя команда отключает диагностический URL, запускает `build` и
`verify:bundle`, отбирает файлы строго по белому списку (без `.cursor`, скрытых
файлов, `.env`, подписей и ключей), проверяет итоговую стадию с `-Force`,
перепроверяет содержимое ZIP, распаковывает и сверяет `dist/config.xml` и
пересчитывает SHA256. В `artifacts` создаются:

- `KinoWatch-0.3.0-build.zip` (или `KinoWatch-0.3.0-<sha7>-build.zip` для
  промежуточных сборок) — готовый `dist`, инструкции и скрипты подписи/установки;
- `KinoWatch-0.3.0-build.zip.sha256` — проверенная контрольная сумма.

Архив не содержит подписи и сертификатов владельца. Каждый пользователь
подписывает его своим Samsung TV профилем с DUID своего телевизора.
Скрипты устанавливают только пакет `KinoWatch1`; системные настройки ТВ
не меняются автоматически.

## Публикация репозитория и CI

Не отправляйте изменения в существующий `origin`, если он указывает на
darkpal/KPuppy. Добавьте отдельный remote к своему репозиторию.

GitHub Actions из `.github/workflows/ci.yml` запускает `npm ci`, `lint`
(включая проверку правил Preact hooks), `lint:css`, `tsc --noEmit`, `test:run`,
`build`, `verify:bundle` (Acorn ES2019 AST + PostCSS Chrome 69 CSS AST + отчёт
размеров в Step Summary) и `prepare-release.ps1` (с суффиксом SHA коммита для
обычных веток и точным именем версии для тегов). CI загружает только архив
сборки и `.sha256` как artifacts; GitHub Release автоматически не публикуется.

## GitHub Release

1. Откройте Releases → Draft a new release.
2. Создайте тег (например, `v0.3.0`) на проверенном коммите.
3. Прикрепите `KinoWatch-0.3.0-build.zip` и `KinoWatch-0.3.0-build.zip.sha256`.
4. При необходимости отметьте **Set as a pre-release**, пока выпуск не проверен
   на целевых моделях ТВ.
5. Исторические заметки первого октябрьского пре-релиза сохранены в
   [RELEASE_NOTES_0.2.2.md](RELEASE_NOTES_0.2.2.md).

Локальный `artifacts/KinoWatch.wgt`, подписанный для тестового телевизора,
не прикладывается как универсальный установщик. Private keys, `.p12`, `.pfx`,
`profiles.xml` и персональные токены не публикуются.

## Проверка содержимого архива

Внутри должны быть `dist/config.xml` (с версией, совпадающей с `package.json`),
`dist/index.html`, `dist/assets/index-*.js`, `dist/icon.png`, `LICENSE`,
`THIRD_PARTY_NOTICES.md`, `dist/licenses/{preact,hls.js,APACHE-2.0}.txt`,
`scripts/package-tizen.ps1`, `scripts/install-tizen.ps1`,
`scripts/tizen-sdk-parsers.ps1`, `docs/INSTALL.md` и `README.md`.
В архиве не должно быть `.cursor`, скрытых dotfiles, `.manifest.tmp`,
`author-signature.xml`, `signature*.xml` или диагностических URL.

На Windows можно проверить сумму:

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\KinoWatch-0.3.0-build.zip
```

Сравните её с опубликованным `.sha256`. Проверка checksum подтверждает
целостность скачанного архива; работоспособность на новой модели проверяется
отдельно и заносится в [COMPATIBILITY.md](COMPATIBILITY.md).
