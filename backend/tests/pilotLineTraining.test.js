// Pilot line training records follow the paper forms (SA503 / SA511 / SA811):
// items in the order of the form, and items no longer on a form dropped.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import app from '../src/server.js';
import pool from '../db/pool.js';
import { createUser, createTrainee, loginAgent } from './helpers.js';

const MIGRATION = fs.readFileSync(path.join(__dirname, '../db/migrations/0151_pilot_line_training_records.sql'), 'utf8');

async function addItem(fleet, category, description, phase = 1, roleScope = 'BOTH') {
  const { rows } = await pool.query(
    `INSERT INTO syllabus_items (fleet, role_scope, phase, category, section, description, required)
     VALUES ($1, $2, $3, $4, 'SYLLABUS', $5, true) RETURNING id`,
    [fleet, roleScope, phase, category, description],
  );
  return rows[0].id;
}

describe('Pilot line training records', () => {
  it('lists items in the order of the paper form and drops items that are no longer on it', async () => {
    await createUser({ name: 'Line Boss', email: 'line-boss@test.local', role: 'HOTC' });
    const agent = request.agent(app);
    await loginAgent(agent, 'line-boss@test.local');

    // Metro: alphabetical would put Cockpit Setup first; the form puts it last.
    await addItem('METRO_23', 'Pre-Departure', 'Cockpit Setup');
    await addItem('METRO_23', 'Pre-Departure', 'Daily/Pre-Flight Inspection');
    await addItem('METRO_23', 'Pre-Departure', 'GPU Use');
    // No longer on the Metro form: one never signed, one signed for someone.
    await addItem('METRO_23', 'Fuel Policy', 'Destination Fuel', 2);
    const signed = await addItem('METRO_23', 'Fuel Policy', 'Taxi Fuel', 2);
    // Dash 8: Battery Start used to be Captain only.
    await addItem('DASH_8', 'Pre-Departure', 'Battery Start', 2, 'CAPTAIN_ONLY');
    await addItem('DASH_8', 'Flight and Maintenance Log', 'Pilot Authorised Maintenance');

    const trainee = await createTrainee({ type: 'PILOT', role: 'CAPTAIN', fleet: 'METRO_23', phase: 1 });
    await pool.query('INSERT INTO syllabus_progress (trainee_id, syllabus_item_id, completed_at) VALUES ($1, $2, now())', [trainee.id, signed]);

    await pool.query(MIGRATION);

    const { body: items } = await agent.get(`/api/syllabus/trainee/${trainee.id}`);
    const preDeparture = items.filter((i) => i.category === 'Pre-Departure').map((i) => i.description);
    expect(preDeparture).toEqual(['Daily/Pre-Flight Inspection', 'GPU Use', 'Cockpit Setup']);
    const fuel = items.filter((i) => i.category === 'Fuel Policy').map((i) => i.description);
    expect(fuel).toEqual(['Taxi Fuel']); // kept only because it was signed

    const { rows: dash } = await pool.query("SELECT role_scope FROM syllabus_items WHERE fleet = 'DASH_8' AND description = 'Battery Start'");
    expect(dash[0].role_scope).toBe('BOTH');
    const { rows: gone } = await pool.query("SELECT 1 FROM syllabus_items WHERE description = 'Pilot Authorised Maintenance' AND fleet = 'DASH_8'");
    expect(gone).toHaveLength(0);
    const { rows: added } = await pool.query("SELECT 1 FROM syllabus_items WHERE description IN ('Fuel Automatic Shut Off System Test', 'RPT Requirements')");
    expect(added).toHaveLength(2);
  });
});
