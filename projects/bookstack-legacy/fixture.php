<?php
// Reviewed BookStack fixture content loaded into the legacy reference and seeded into the converted app through the baseline export.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0

return ['version' => 1, 'admin' => ['name' => 'Fixture user 1', 'email' => 'fixture-1@example.invalid'], 'books' => [['key' => 'api', 'name' => 'API Guidelines', 'description' => '<p>Conventions for designing and reviewing HTTP APIs.</p>', 'pages' => [['name' => 'Naming Conventions', 'html' => '<p>Use plural nouns for collections and kebab-case for multi-word paths.</p>'],
    ['name' => 'Error Responses', 'html' => '<p>Return a JSON problem object with a stable error code and a human readable message.</p>']]],
    ['key' => 'runbooks', 'name' => 'Platform Runbooks', 'description' => '<p>Operational procedures for the shared platform services.</p>', 'chapters' => [['name' => 'Incident Response', 'description' => '<p>How to declare, run and close an incident.</p>', 'pages' => [['name' => 'Severity Levels', 'html' => '<p>Severity 1 means a customer-facing outage; severity 3 is a degraded internal tool.</p>'],
    ['name' => 'On-call Handover', 'html' => '<p>Hand over open incidents, recent deployments and known risks at the end of each shift.</p>']]],
    ['name' => 'Deployments', 'description' => '<p>Shipping and rolling back changes safely.</p>', 'pages' => [['name' => 'Rolling Back a Release', 'html' => '<p>Redeploy the previous signed image and confirm health checks before closing the change.</p>']]]]],
    ['key' => 'starter', 'name' => 'New Starter Guide', 'description' => '<p>Everything a new team member needs in the first week.</p>', 'chapters' => [['name' => 'First Day', 'description' => '<p>Accounts, equipment and introductions.</p>', 'pages' => [['name' => 'Accounts and Access', 'html' => '<p>Request repository, chat and wiki access from your team lead on day one.</p>']]]]],
    ['key' => 'releases', 'name' => 'Release Notes', 'description' => '<p>Summaries of each product release.</p>', 'pages' => [['name' => 'Release 1.0', 'html' => '<p>The first general availability release with search, shelves and page revisions.</p>']]]], 'shelves' => [['name' => 'Engineering Handbook', 'description' => '<p>Shared engineering practices and runbooks.</p>', 'books' => ['api', 'runbooks']],
    ['name' => 'Onboarding', 'description' => '<p>Material for people joining the team.</p>', 'books' => ['starter']]]];
