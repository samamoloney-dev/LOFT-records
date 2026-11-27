import bcrypt from 'bcryptjs';
import pool from '../db/pool.js';

export const PASSWORD = 'password123';
const ALL_FLEETS = ['DASH_8', 'FOKKER_100', 'METRO_23', 'CA_DASH_8', 'CA_FOKKER_100'];

export async function createUser({ name = 'Test User', email, role, fleets = ALL_FLEETS }) {
  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  const { rows } = await pool.query(
    `INSERT INTO users (name, email, password_hash, role, fleets)
     VALUES ($1, $2, $3, $4, $5::fleet[]) RETURNING *`,
    [name, email, passwordHash, role, fleets],
  );
  return rows[0];
}

export async function createTrainee({ firstName = 'Trainee', lastName = 'One', type = 'PILOT', role = 'FIRST_OFFICER', fleet = 'DASH_8', phase = 1 }) {
  const { rows } = await pool.query(
    `INSERT INTO trainees (first_name, last_name, type, role, fleet, phase)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [firstName, lastName, type, role, fleet, phase],
  );
  return rows[0];
}

// Signs the agent in. Login is a bearer token (not a cookie), so the token is
// attached to everything the agent sends from here on.
export async function loginAgent(agent, email) {
  const res = await agent.post('/api/auth/login').send({ email, password: PASSWORD });
  if (res.body.token) agent.set('Authorization', `Bearer ${res.body.token}`);
  return res;
}
