#!/bin/bash

# SPDX-FileCopyrightText: 2026 The OpenAlter Authors
#
# SPDX-License-Identifier: Apache-2.0

set -e
exec node dist/index.js --mode scrape
