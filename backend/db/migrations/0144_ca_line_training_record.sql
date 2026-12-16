-- Cabin attendant line training rebuilt to match the paper records: SA 541
-- (Dash 8) and SA 542 (Fokker 100), Rev 26/03.
-- Each flight has its own duty sheet with one tick and one comment per heading
-- (the sheets are in src/lib/caLineTraining.js and frontend lib/caSheets.js),
-- so it is kept on the flight rather than as syllabus items.
ALTER TABLE flights ADD COLUMN ca_sheet JSONB;
ALTER TABLE syllabus_items ADD COLUMN sort_order INTEGER;
ALTER TABLE syllabus_progress ADD COLUMN result TEXT CHECK (result IN ('SATISFACTORY', 'UNSATISFACTORY', 'NA'));
ALTER TABLE syllabus_progress ADD COLUMN comment TEXT;

-- Required Flights (SA 541 page 4) entered by hand. Those ticked on a flight
-- are read from the flight itself.
CREATE TABLE ca_required_flights (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trainee_id     UUID NOT NULL REFERENCES trainees(id) ON DELETE CASCADE,
  key            TEXT NOT NULL,
  completed_date DATE NOT NULL,
  signed_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  signed_by_name TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_ca_required_flights_trainee ON ca_required_flights(trainee_id);

-- Check to Line is held until the record is complete. HOTC or HOFO can go
-- ahead anyway, with a reason that stays on the form. The signature dates are
-- the ones the form already sends.
ALTER TABLE check_to_line_forms ADD COLUMN override_reason TEXT;
ALTER TABLE check_to_line_forms ADD COLUMN override_by_name TEXT;
ALTER TABLE check_to_line_forms ADD COLUMN override_at TIMESTAMPTZ;
ALTER TABLE check_to_line_forms ADD COLUMN assessor_signature_at TIMESTAMPTZ;
ALTER TABLE check_to_line_forms ADD COLUMN candidate_signature_at TIMESTAMPTZ;

-- Cabin attendant ground school in the order of pages 2 and 3 of both records,
-- Initial Training then Conversion Training, instead of alphabetically.
ALTER TABLE ground_school_items ADD COLUMN sort_order INTEGER;
UPDATE ground_school_items g SET sort_order = o.sort_order
  FROM (VALUES
  ('SMS Training', 1),
  ('HF/NTS Training', 2),
  ('DAMP Training', 3),
  ('Dangerous Goods Awareness', 4),
  ('Cabin Attendant Knowledge of Aviation, Regulations Duties and Responsibilities', 5),
  ('Effective Communication Training', 6),
  ('Fire & Smoke Initial Training', 7),
  ('General Survival Training', 8),
  ('Water Survival Training', 9),
  ('Physiological effects of Flying', 10),
  ('First Aid Training - Including CPR', 11),
  ('Passenger handling Training', 12),
  ('Senior Cabin Attendant Training', 13),
  ('English Language Proficiency', 14),
  ('Crew Incapacitation Training', 101),
  ('Doors & Exits', 102),
  ('Evacuation Slides', 103),
  ('Cabin Attendant Fire and Smoke Training', 104),
  ('Cabin Attendant Aircraft Systems Training', 105),
  ('Cabin Normal and Emergency Procedures Training', 106)
  ) AS o(description, sort_order)
 WHERE g.fleet IN ('CA_DASH_8', 'CA_FOKKER_100') AND g.description = o.description;

-- The earlier items are replaced. Anything already ticked is left alone.
DELETE FROM syllabus_items si
 WHERE si.fleet IN ('CA_DASH_8', 'CA_FOKKER_100') AND si.syllabus_id IS NULL
   AND NOT EXISTS (SELECT 1 FROM flight_syllabus_progress p WHERE p.syllabus_item_id = si.id)
   AND NOT EXISTS (SELECT 1 FROM syllabus_progress p WHERE p.syllabus_item_id = si.id);

INSERT INTO syllabus_items (fleet, role_scope, phase, category, section, description, notes, required, sort_order)
VALUES
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Please tick when Trainee has been shown the following;', 'Flight Crew Room
Terminal Dispatch Office
Ramp Room
Stores
Operations/CA Manager''s office', true, 1),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Please tick when Trainee has been shown the following;', 'Internal Emailing
AVSAFE Reporting
CA Meeting Minutes
Memo Acknowledgement
Leave Application/Enquiry
Forms on AvBase', true, 2),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Please tick when Trainee understands all roster duties/requirements;', 'When to check Roster (After 4.30pm)
12-hour Duty
Split Double
Standby/Airport Standby', true, 3),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Discuss when and how to call Operations if unfit for duty including After Hours.', NULL, true, 4),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Discuss differences between RPT/Charter.', NULL, true, 5),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Complete or discuss an all-day duty.', NULL, true, 6),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Complete or discuss a cross-hire flight.', NULL, true, 7),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Demonstrated correct operation of baggage compartment internal door.', NULL, true, 8),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Demonstrate correct operation of galley service door.', NULL, true, 9),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Occupied the jump seat. (Not a requirement)', NULL, false, 10),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What do you do if a passenger leaves lost property on board an aircraft?', NULL, true, 11),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What Information needs to be checked on a passenger boarding pass?', NULL, true, 12),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Discuss the procedure when a pre-departure head count is incorrect.', NULL, true, 13),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Discuss procedure when faced with an intoxicated passenger.', NULL, true, 14),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Discuss a static take-off and rolling take-off.', NULL, true, 15),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Discuss a single engine turnaround and the procedures that follow.', NULL, true, 16),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Discuss Aircraft Swaps & Delays.', NULL, true, 17),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Discuss all additional PAs. Divert mid-flight, transit, turbulence, medical assistance etc', NULL, true, 18),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Confirm when and how to call Cabin Secure Dash 100 & 300.', NULL, true, 19),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'How often do we need to check on Passengers/Crew/Toilet?', NULL, true, 20),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What procedures are to be followed when a pilot requests to leave the flight deck?', NULL, true, 21),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What considerations should be made when entering the flight deck?', NULL, true, 22),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What is your 20 second review?', NULL, true, 23),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What do you do if you notice a tripped circuit breaker?', NULL, true, 24),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What procedures are to be followed when using hot water, urns and coffee machines?', NULL, true, 25),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'When would you report any abnormal events/cabin defects? Discuss MEL', NULL, true, 26),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What is the DG Challenge and when would we be required to do it?', NULL, true, 27),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What toilet smoke detection systems are on the aircraft?', NULL, true, 28),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What toilet fire suppression systems are on the aircraft?', NULL, true, 29),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What baggage compartment smoke detection systems are on the aircraft?', NULL, true, 30),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'How is the cabin temperature controlled?', NULL, true, 31),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What is Standard Seating? How and when would you be required to do this?', NULL, true, 32),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What are some galley differences in the fleet?', 'Discuss XKI/XKJ hot water system.
Discuss XFT/XFU layout, inc overhead lockers, bin access and placement of call light indicator.', true, 33),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Trainee is competent with Special Needs Passengers - Regulations & Briefs;', 'Unaccompanied Minors
Wheelchair/DPL Passengers
Infants
Guide dogs
Persons in Custody
Limitations for pregnant Passengers
Visually Impaired/Hearing Impaired', true, 34),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Trainee is competent with the following Regulations & Requirements;', 'Refuelling with Passengers on board
Exit Row Seating Requirements
Sterile/No contact period
Cabin Securing on Short Sectors
Cabin Lighting requirements (Take-off, Landing, Cruise)', true, 35),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Trainee is competent with all Communication;', 'Usage of Interphone
Call Light Indicator
Different Chimes
Normal Call
Emergency Call - Primary/Secondary
Severe Turbulence - Primary/Secondary', true, 36),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Emergency Lights', 'Components/Duration/Activation', true, 37),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'ELT', 'Location/Duration/Activation', true, 38),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'PBE', 'Location (Aircraft Differences)
Pre-flight Checks (Different Types)
Operation
Duration
Precautions', true, 39),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Life Jackets', 'Location
Pre-flight Checks
Features
Inflation Rules
When are they required
Exits to be used
Infant Life Jackets
Lifejacket Brief/Demonstration', true, 40),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'UPK', 'Location/Contents
Pre-flight checks
Operation/Post Use', true, 41),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Pocket Mask', 'Location
Pre-flight checks
Operation/Precaution', true, 42),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Survival Kit', 'Type/Location/Contents', true, 43),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Emergency First Aid Kit', 'Pre-flight Check/Contents/Location
What to do if you open one
SAMPLE', true, 44),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'BCF Fire Extinguisher', 'Location (Aircraft Differences)
Pre-flight Checks
Duration
Operation
Precautions
Considerations with the passengers
Demonstrate removal and re-stowage of BCF', true, 45),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Fire Fighting Drills', 'Primary/Communicator/Assist
Cabin Fire
Galley Fire
Toilet/Baggage Hold/Overhead Locker
Waste Bin Fire
PED Fire
Passenger Clothing Fire
Post Fire Procedures', true, 46),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Dangerous Goods Spill Kit', 'Location/Contents
Primary/Communicator/Assist
Where to stow a DG Spill
DG Manual', true, 47),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Restraints', 'Location/Contents
When/How would we use them', true, 48),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Crash Axe', 'Location
What is it used for', true, 49),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Infant/Extension Seatbelts', 'Location/Aircraft Differences
Pre-flight Checks', true, 50),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Quick Don & Smoke Goggles', 'Location/Aircraft Differences', true, 51),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Oxygen Bottles', 'Location/Aircraft Differences
Pre-flight Checks/PSI''s
Different types of Masks
Administration/Post Use
Precautions
Demonstrate removal and re-stowage of O2 bottles', true, 52),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Depressurisation', 'Gradual/Rapid
Drill/Follow Up Drill including PA''s
Cracked cabin window procedure', true, 53),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Unlawful Interference', 'Bomb Threat
Hijacking
Unruly, disruptive and violent pax', true, 54),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Emergency''s/Evacuations', 'Three Situation Types
PIEMAN
Prepared, Unprepared & Rapid disembarkation
10 Point Cabin Prep
Evacuation Likely/Unlikely/Necessary/Unnecessary
Evacuation Drill
Commands
Emergency Exits
Ditching
Brace Positions/Flight crew Initiation
CA initiated brace position
CA initiated evacuation', true, 55),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Survival', 'Four Priorities of Survival
HELP Position/Group Huddle', true, 56),
  ('CA_DASH_8', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Trainee can identify the Signs & Symptoms of the following conditions & the correct management;', 'Dehydration
Heat Exhaustion
Hypothermia
Hypoxia/Oxygen Paradox
Chest pain
Epileptic Fit
Stroke
Nosebleed
Hyperventilation
Allergic Reaction
Asthma Attack
CPR
Incapacitated Pilot Duties', true, 57),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Occupied the jump seat (Not a Requirement)', NULL, false, 1),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Discuss the procedures to take when pre-departure head count is incorrect.', NULL, true, 2),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Discuss the oven procedures (operation and precautions)', NULL, true, 3),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Discuss cabin layout and passenger seating requirements.', NULL, true, 4),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Discuss Cabin Lighting requirements', NULL, true, 5),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What considerations should be made when entering the Flight Deck?', NULL, true, 6),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Discuss the procedure to follow when a flight crew member is leaving the flight deck in-flight.', NULL, true, 7),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Trainee can operate the air stair door (L1) and can recall the precautions when operating.', NULL, true, 8),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Trainee can operate the galley service door (R1) and can recall the precautions.', NULL, true, 9),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Trainee can ARM/DISARM R1 Door and is confident with the correct procedure.', NULL, true, 10),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Discuss the emergency operation of exits in the cabin and flight deck including the escape ropes.', NULL, true, 11),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Trainee can recall the evacuation slide procedures. (including ditching)', NULL, true, 12),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Trainee can recall the non-inflated slide procedures.', NULL, true, 13),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What toilet smoke detection systems are on the aircraft?', NULL, true, 14),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What toilet fire suppression systems are on the aircraft?', NULL, true, 15),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'What baggage compartment smoke detection and fire suppression systems are on the aircraft?', NULL, true, 16),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Discuss all Communication Signals;', 'Usage of Interphone
Call Light Indicator
Different Chimes
Normal Call
Emergency Call, Primary/Secondary
Severe Turbulence, Primary/Secondary', true, 17),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Emergency Lights', 'Components/Duration/Activation', true, 18),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'DME Torch', 'Pre-flight Check/Location
Activation/Duration/Precautions', true, 19),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'ELT', 'Pre-flight Check/Location
Duration/Activation', true, 20),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Emergency First Aid Kit', 'Pre-flight Check/Contents/Location
What to do if you open one
SAMPLE', true, 21),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Megaphone', 'Pre-flight Check/Location
Operation/Precautions', true, 22),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'PBE', 'Pre-flight Checks/Location/Duration
Operation/Precautions', true, 23),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Life Jackets', 'Pre-flight Checks/Location
Features/Inflation rules
When are they required
Exits to be used
Infant Life Jackets', true, 24),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Survival Kit', 'Type/Location/Contents', true, 25),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Infant/Extension Seatbelts', 'Location
Pre-flight Checks
Precautions', true, 26),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'UPK', 'Pre-flight Checks/Contents/Location
Operation/Post Use', true, 27),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Pocket Mask', 'Pre-flight Checks/Location
Operation/Precautions', true, 28),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Halon/BCF Fire Extinguisher', 'Pre-flight Checks/Location/Duration
Operation/Precautions
Considerations with the passengers', true, 29),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'P.E.D Fire Safe Bag', 'Pre-flight Checks/Location
Operation/Precautions', true, 30),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Fire Fighting Drills', 'Primary/Communicator/Assist
Cabin Fire
Galley Fire
Toilet/Baggage Hold/Overhead Locker
Passenger Clothing Fire
PED Fire
Waste Bin Fire
Oven Fire Drill
Post Fire Procedures', true, 31),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Dangerous Goods Spill Kit', 'Location/Contents/Drill
Primary/Communicator/Assist Drill
DG Manual
Where to stow a DG Spill', true, 32),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Restraints', 'Location/Contents
When/How would we use them', true, 33),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Crash Axe', 'Location/What is it used for
Precautions', true, 34),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Quick Don & Smoke Goggles', 'Location', true, 35),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Oxygen Bottles', 'Location
Pre-flight Checks, PSI''s
Different types of Masks
Administration/Post Use
Precautions', true, 36),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Fixed Oxygen System', 'Location/Masks in each unit
Activation/Duration', true, 37),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Depressurisation', 'Gradual/Rapid
Drill/Follow Up Drill, incl PA''s
Cracked Cabin Window Procedure', true, 38),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Unlawful Interference', 'Bomb Threat
Hijacking
Unruly, disruptive and violent pax', true, 39),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Emergencies/Evacuations', 'Three Situation Types
Prepared/Unprepared/Rapid
PIEMAN
10 Point Cabin Prep
Evacuation Likely/Unlikely
Evacuation Necessary/Unnecessary
Evacuation Drill
Commands
Emergency Exits
Ditching
Brace Positions/Flight Crew Initiation
CA Initiated Brace Position
CA Initiated Evacuations', true, 40),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Survival', 'Four Priorities of Survival
HELP Position/Group Huddle', true, 41),
  ('CA_FOKKER_100', 'BOTH', 1, 'Discussion List', 'DISCUSSION', 'Trainee can identify the Signs & Symptoms of the following conditions & the correct management;', 'Dehydration
Heat Exhaustion
Hypothermia
Hypoxia/Oxygen Paradox
Chest pain
Epileptic Fit
Stroke
Nose Bleed
Hyperventilation
Allergic Reaction
Asthma Attack
CPR
Incapacitated Pilot Duties', true, 42);
