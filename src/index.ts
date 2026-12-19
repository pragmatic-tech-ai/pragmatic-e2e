#!/usr/bin/env node
import { Cli } from './cli/cli.js';

process.exitCode = await new Cli().Execute(process.argv.slice(2));
