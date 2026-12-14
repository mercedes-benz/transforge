<?php
// Exports a version 2 sanitized seed export from the running legacy reference database.
// The schema section is taken from the reviewed export of the same pinned revision and must match the live migration ledger.
// Usage inside the legacy container: php export-baseline.php <reviewed-v2-export.json>  > export.json
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0

use Illuminate\Support\Facades\DB;

require '/opt/bookstack/vendor/autoload.php';
$app = require '/opt/bookstack/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$reviewed = json_decode((string) file_get_contents((string) ($argv[1] ?? '')), true, 64, JSON_THROW_ON_ERROR);
if (($reviewed['version'] ?? null) !== 2 || !is_array($reviewed['schema'] ?? null)) {
    fwrite(STDERR, "A reviewed version 2 export is required.\n");
    exit(2);
}
$ledger = DB::table('migrations')->orderBy('id')->pluck('migration')->all();
if ($ledger !== $reviewed['appliedMigrations']) {
    fwrite(STDERR, "The live migration ledger differs from the reviewed export.\n");
    exit(3);
}
$redacted = ['users' => ['password' => 'DISABLED-FIXTURE-ACCOUNT', 'remember_token' => null]];
$runtimeOnly = ['sessions', 'cache', 'cache_locks', 'jobs', 'failed_jobs'];
$coerce = function (string $type, $value) {
    if ($value === null) return null;
    return match ($type) {
        'integer' => (int) $value,
        'boolean' => (bool) (int) $value,
        default => (string) $value,
    };
};
$tables = [];
foreach ($reviewed['schema'] as $table) {
    $name = $table['name'];
    if (!preg_match('/^[a-z0-9_]+$/', $name)) throw new RuntimeException('Invalid table name.');
    $columns = array_column($table['columns'], 'type', 'name');
    foreach (array_keys($columns) as $column) {
        if (!preg_match('/^[a-z0-9_]+$/', $column)) throw new RuntimeException('Invalid column name.');
    }
    $keys = array_column(array_filter($table['columns'], fn ($column) => $column['primary']), 'name') ?: array_keys($columns);
    $query = DB::table($name)->select(array_keys($columns));
    foreach ($keys as $key) $query->orderBy($key);
    $rows = in_array($name, $runtimeOnly, true) ? [] : $query->get()->map(function ($row) use ($columns, $coerce, $redacted, $name) {
        $out = [];
        foreach ($columns as $column => $type) {
            $out[$column] = array_key_exists($column, $redacted[$name] ?? []) ? $redacted[$name][$column] : $coerce($type, $row->{$column});
        }
        return $out;
    })->all();
    $tables[] = ['table' => $name, 'rows' => $rows];
}
echo json_encode(['version' => 2, 'sourceCommit' => $reviewed['sourceCommit'], 'appliedMigrations' => $ledger,
    'schema' => $reviewed['schema'], 'tables' => $tables], JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR), "\n";
