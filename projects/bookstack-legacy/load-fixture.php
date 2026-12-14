<?php
// Loads the reviewed fixture into the pinned legacy app through its own repositories, so derived tables are legacy-produced.
// Usage inside the legacy container: php load-fixture.php <fixture.php> <admin-password-file>
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0

use BookStack\Entities\Models\Book;
use BookStack\Entities\Repos\BookRepo;
use BookStack\Entities\Repos\BookshelfRepo;
use BookStack\Entities\Repos\ChapterRepo;
use BookStack\Entities\Repos\PageRepo;
use BookStack\Users\Models\User;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Hash;

require '/opt/bookstack/vendor/autoload.php';
$app = require '/opt/bookstack/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

[$script, $fixturePath, $passwordPath] = $argv + [null, null, null];
$fixture = require (string) $fixturePath;
$password = trim((string) file_get_contents((string) $passwordPath));
if (($fixture['version'] ?? null) !== 1 || strlen($password) < 24) {
    fwrite(STDERR, "Invalid fixture or admin password.\n");
    exit(2);
}
if (Book::query()->withTrashed()->exists()) {
    fwrite(STDERR, "Legacy content already exists; refusing to load the fixture twice.\n");
    exit(3);
}

$admin = User::query()->where('email', 'admin@admin.com')->firstOrFail();
$admin->forceFill([
    'name' => $fixture['admin']['name'],
    'email' => $fixture['admin']['email'],
    'password' => Hash::make($password),
    'email_confirmed' => true,
])->save();
Auth::login($admin);
setting()->put('app-public', 'true');

$bookRepo = app(BookRepo::class);
$chapterRepo = app(ChapterRepo::class);
$pageRepo = app(PageRepo::class);
$publish = function ($parent, array $page) use ($pageRepo) {
    $draft = $pageRepo->getNewDraftPage($parent);
    return $pageRepo->publishDraft($draft, ['name' => $page['name'], 'html' => $page['html']]);
};

$books = [];
foreach ($fixture['books'] as $item) {
    $book = $bookRepo->create(['name' => $item['name'], 'description_html' => $item['description']]);
    $books[$item['key']] = $book->id;
    foreach ($item['chapters'] ?? [] as $chapterItem) {
        $chapter = $chapterRepo->create(['name' => $chapterItem['name'], 'description_html' => $chapterItem['description']], $book);
        foreach ($chapterItem['pages'] as $page) {
            $publish($chapter, $page);
        }
    }
    foreach ($item['pages'] ?? [] as $page) {
        $publish($book, $page);
    }
}
foreach ($fixture['shelves'] as $shelf) {
    app(BookshelfRepo::class)->create(['name' => $shelf['name'], 'description_html' => $shelf['description']],
        array_map(fn (string $key) => $books[$key], $shelf['books']));
}
fwrite(STDOUT, json_encode(['books' => count($books), 'shelves' => count($fixture['shelves'])]) . "\n");
