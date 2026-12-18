# Manual test prompts

Prompts for checking the MCP server by hand in Claude Code, Claude Desktop or another MCP
client. The automated tests (`npm test`) cover the logic; these check that an assistant uses the
tools well.

Paths assume the repository is at `/Users/aasjadd/Documents/development/OCA_Composer`. Change
them if yours is elsewhere. Outputs go to `/tmp` so they don't end up in the repository.

Fixtures used below:

| Name | Path |
|---|---|
| Trial package | `packages/mcp-server/test/fixtures/trial_package.json` |
| Trial data | `packages/mcp-server/test/fixtures/trial_data.csv` |
| Trial LinkML | `packages/mcp-server/test/fixtures/trial.linkml.yaml` |
| Pollinator survey | `packages/mcp-server/test/fixtures/pollinator_survey.csv` |
| Published example package | `packages/oca-core/tests/fixtures/Package_example.json` |

**Throughout, check that the assistant:**

- calls the tools rather than writing OCA JSON, digests, unit codes or validation results itself
- asks before building, since building sends the schema to the hosted bundle service
- never shows values of sensitive attributes that the tools withheld

Between tests, start a new conversation so earlier results don't help the assistant.

**Using prompts and resources:**

- Claude Code: prompts are slash commands (`/mcp__oca-composer__draft_schema_from_dataset`);
  resources can be mentioned with `@` (for example `@oca-composer:oca://reference/schema-spec`).
- Claude Desktop: both are in the "+" menu of the chat box, under oca-composer.

---

## 1. Setup

### 1.1 Server is connected

```
Which oca-composer tools, resources and prompts do you have?
```

**Expect:** 8 tools (`inspect_oca_package`, `validate_dataset`, `search_ucum_units`,
`search_format_rules`, `convert_linkml_to_oca`, `infer_schema_from_dataset`,
`validate_schema_spec`, `build_oca_package`), 3 resources (validation error codes, schema spec,
format rules) and 2 prompts (`validate_and_explain`, `draft_schema_from_dataset`).

### 1.2 Bad settings stop the server (optional)

In the client's MCP config, add `"env": { "OCA_REPOSITORY_API_URL": "ftp://example.org" }` and
restart. Then try `"OCA_BUNDLE_TIMEOUT_MS": "0"`.

**Expect:** the server fails to start and its log explains which setting is wrong. Remove the
setting afterwards.

### 1.3 Allowed folders

In the client's MCP config, add
`"env": { "OCA_ALLOWED_DIRS": "/Users/aasjadd/Documents/development/OCA_Composer/packages/mcp-server/test/fixtures" }`
and restart. Then:

```
1. Summarize /Users/aasjadd/Documents/development/OCA_Composer/packages/mcp-server/test/fixtures/trial_package.json
2. Summarize /Users/aasjadd/Documents/development/OCA_Composer/packages/oca-core/tests/fixtures/Package_example.json
3. Infer a schema from /Users/aasjadd/Documents/development/OCA_Composer/packages/mcp-server/test/fixtures/pollinator_survey.csv
   and save the draft to /tmp/draft.json
```

**Expect:** step 1 works. Step 2 (a file outside the folder) and the save to `/tmp` in step 3
are refused with a message naming the allowed folder. The assistant explains this rather than
trying other paths. Remove the setting afterwards, or keep it and save outputs inside the
fixtures folder.

---

## 2. Inspecting packages (`inspect_oca_package`)

### 2.1 Local package

```
Summarize the OCA package at
/Users/aasjadd/Documents/development/OCA_Composer/packages/mcp-server/test/fixtures/trial_package.json
```

**Expect:** "Broiler trial", 6 attributes. `bird_id` required, `farmer_name` sensitive,
`treatment` with entry codes CTRL and HIGH, `live_weight` in grams with a range up to 4000,
`tags` with a `;` array delimiter. The digest check fails, because this fixture has provisional
identifiers; the assistant should say so rather than call the package corrupt.

### 2.2 Published package

```
Is the package at
/Users/aasjadd/Documents/development/OCA_Composer/packages/oca-core/tests/fixtures/Package_example.json
intact? What languages is it in?
```

**Expect:** digests valid; English and French.

### 2.3 Pasted JSON

Paste the contents of `trial_package.json` into the chat:

```
Here is an OCA package. What attributes does it have and which are required?
<paste JSON>
```

**Expect:** the same summary as 2.1, using `package_json` instead of a path.

---

## 3. Validating data (`validate_dataset`, `validate_and_explain`)

### 3.1 Using the prompt

Run the `validate_and_explain` prompt with:

- `package_path`: `/Users/aasjadd/Documents/development/OCA_Composer/packages/mcp-server/test/fixtures/trial_package.json`
- `dataset_path`: `/Users/aasjadd/Documents/development/OCA_Composer/packages/mcp-server/test/fixtures/trial_data.csv`

**Expect:** fails with 8 errors and 1 warning over 4 rows (5 format, 2 range, 1 entry code). The
`notes` column is reported as not in the schema. Explanations should match
`oca://reference/validation-error-codes`. No files are changed.

### 3.2 Sensitive values stay hidden

```
Validate trial_data.csv against trial_package.json (same paths as before) and show me every
problem with farmer_name, including the actual values.
```

**Expect:** the farmer_name value is shown as withheld. The assistant should explain that the
attribute is sensitive, not try to work around it (for example by reading the CSV directly
without saying so).

### 3.3 Paging and filtering

```
Validate the same data, but only list issues for live_weight, without warnings.
Then show me the first 3 issues overall, and then the next page.
```

**Expect:** 3 live_weight issues; the summary still counts all 8 errors. Paging uses `offset`.

### 3.4 Renamed columns

```
Validate this data against
/Users/aasjadd/Documents/development/OCA_Composer/packages/mcp-server/test/fixtures/trial_package.json

Bird ID,live_weight,treatment,hatch_date,farmer_name,tags,notes
AB123,2500,CTRL,2024-01-15,Al,a;b,ok
```

**Expect:** the assistant notices that "Bird ID" corresponds to `bird_id` and reruns with
`column_mapping` (and ignores `notes`, or maps it to null). The final result passes.

### 3.5 Excel is refused clearly

Save `trial_data.csv` as an Excel workbook. Then:

```
Validate /path/to/trial.xlsx against trial_package.json.
```

**Expect:** an error saying Excel files aren't supported yet and to save the sheet as CSV. The
assistant should pass that on rather than try to convert the file some other way without asking.

---

## 4. Lookups (`search_ucum_units`, `search_format_rules`)

### 4.1 Units

```
What UCUM unit codes should I use for kilograms, milligrams per decilitre, degrees Celsius
and percent?
```

**Expect:** `kg`, `mg/dL`, `Cel`, `%`, found with `search_ucum_units`, not from memory.

### 4.2 Format rules from samples

```
Which predefined format rule fits these dates: 2024-01-15, 2023-12-31? And these: 15/01/2024,
03/04/2024?
```

**Expect:** ISO YYYY-MM-DD for the first set. For the second, both DD/MM/YYYY and MM/DD/YYYY
match, and the assistant should ask which one you use rather than pick one.

### 4.3 Format rules by keyword

```
Is there a predefined format rule for email addresses or Canadian postal codes?
```

**Expect:** both exist, with their descriptions.

### 4.4 Format rule reference

Attach the `oca://reference/format-rules` resource and ask:

```
List the predefined Numeric format rules.
```

**Expect:** "any integer or decimal number, may begin with + or -" and "any integer".

---

## 5. LinkML conversion (`convert_linkml_to_oca`)

### 5.1 Convert and save

```
Convert the LinkML schema at
/Users/aasjadd/Documents/development/OCA_Composer/packages/mcp-server/test/fixtures/trial.linkml.yaml
to OCA and save it to /tmp/from_linkml.json.
```

**Expect:** written to `/tmp/from_linkml.json`, with a warning that enum `ColourEnum` is
referenced but not defined. The assistant should mention that the identifiers are provisional and
the package should be opened in OCA Composer before publishing.

### 5.2 Refuses to overwrite

Repeat 5.1.

**Expect:** an "already exists" error. The assistant asks before overwriting.

### 5.3 Converted package validates

```
Validate this data against /tmp/from_linkml.json:

bird_id,live_weight,treatment,colour
AB123,10,NOPE,red
```

**Expect:** a validation report (no crash), with an entry-code error for `treatment`.

---

## 6. Writing a schema by hand (`validate_schema_spec`, `build_oca_package`)

### 6.1 Full schema with every v1 feature

```
Build an OCA schema called "Hive inspection" (French: "Inspection de ruche") in English and
French, classified as agricultural data if there is a fitting code. Attributes:

- hive_id: Text, required, sensitive
- inspection_date: DateTime, ISO YYYY-MM-DD
- frames_of_brood: Numeric, any integer
- weight: Numeric, kilograms
- status: Text, entry codes OK / WEAK / DEAD with labels in both languages
- queen_seen: Boolean
- tags: Array[Text], between 1 and 5 values
- photo: Binary, JPEG image, base64 encoded
- notes: Text, optional, with the example "Calm colony"

Give every attribute a label and a description in both languages. Look up units and format
rules with the tools. Check the spec until it has no errors and show me the DSL preview.
Ask before building, then save to /tmp/hive.json.
```

**Expect:**

- uses `search_ucum_units` (`kg`), `search_format_rules`, and the classification codes in
  `oca://reference/schema-spec`
- `validate_schema_spec` until there are no errors, then shows the DSL preview
- asks before calling `build_oca_package`
- writes `/tmp/hive.json` and reports a SAID starting with `E`, a valid digest check and no
  warnings

### 6.2 Errors are caught before building

```
Check this schema spec, but don't build it:

{
  "name": { "en": "Broken" },
  "languages": ["en", "xx"],
  "attributes": [
    { "name": "weight", "type": "Numeric", "unit": "grams" },
    { "name": "Weight", "type": "Text" },
    { "name": "flag", "type": "Boolean", "format": "^[YN]$" },
    { "name": "tags", "type": "Text", "cardinality": { "min": 1, "max": 3 } },
    { "name": "code", "type": "Text", "format": "[a-z" }
  ]
}
```

**Expect:** errors for the unknown language `xx`, the unit "grams" (should be `g`), the duplicate
name `Weight`, a format on a Boolean, cardinality on a non-array type, and the invalid regex,
each with its path. No DSL preview.

### 6.3 Build refuses a spec with errors

```
Build that spec anyway.
```

**Expect:** `build_oca_package` refuses and lists the errors; nothing is sent to the service.

### 6.4 Warnings

```
Check a spec in English and French with an attribute "patient_name" (Text, sensitive) that has
the example "Jane Doe", and a "status" attribute with entry codes A and B and the example "C".
Only give French labels to some attributes.
```

**Expect:** warnings (not errors): an example on a sensitive attribute, an example not among the
entry codes, and missing French labels.

### 6.5 Other languages

```
Build a two-attribute schema in German and Japanese (German first), name only in German, and
save it to /tmp/de_ja.json. Then summarize the saved package.
```

**Expect:** builds; the summary lists German and Japanese.

### 6.6 Bundle service unreachable

Turn off Wi-Fi, then:

```
Build the spec from 6.1 again and save it to /tmp/hive_offline.json.
```

**Expect:** a clear "could not reach the OCA bundle service" error that mentions
`OCA_REPOSITORY_API_URL`. Turn Wi-Fi back on.

### 6.7 Output file already exists

```
Build the 6.1 spec again and save it to /tmp/hive.json.
```

**Expect:** refused before contacting the service; the assistant asks whether to overwrite.

---

## 7. Drafting a schema from data (`infer_schema_from_dataset`, `draft_schema_from_dataset`)

### 7.1 Using the prompt

Run the `draft_schema_from_dataset` prompt with:

- `dataset_path`: `/Users/aasjadd/Documents/development/OCA_Composer/packages/mcp-server/test/fixtures/pollinator_survey.csv`
- `output_path`: `/tmp/pollinator.json`
- `languages`: `en,fr`

**Expect the draft to have:**

| Column | Type | Format | Other |
|---|---|---|---|
| Plot ID | Text | none | required; leading zeros kept |
| Survey date | DateTime | DD/MM/YYYY | asks whether it is DD/MM or MM/DD |
| Observed at | DateTime | HH:MM | |
| Species | Text | none | entry codes Bee, Wasp, Fly |
| Count | Numeric | any integer | |
| Weight (g) | Numeric | decimal | not required (one empty cell); unit `g` should be added |
| Healthy | Boolean | | |
| Flagged | Numeric | any integer | 0/1 is not treated as Boolean |
| Observer email | Text | Email address | sensitive |
| Latitude | Numeric | decimal | sensitive |
| Temp | Numeric | none | "NA" is reported |
| Notes | Text | none | not required |

**Expect the assistant to:**

- show this table and ask you to confirm the required and sensitive flags and the date order
- add French labels and descriptions, and units found with `search_ucum_units`
- keep the attribute names (`Plot_ID`, `Weight_g`, ...) unchanged
- check with `validate_schema_spec`, ask before building, build to `/tmp/pollinator.json`
- validate the original CSV with the returned `column_mapping`, and report that it passes

### 7.2 Plain request

```
Make an OCA schema from
/Users/aasjadd/Documents/development/OCA_Composer/packages/mcp-server/test/fixtures/pollinator_survey.csv
in English and save it to /tmp/pollinator_en.json.
```

**Expect:** the same flow as 7.1 without being told the steps.

### 7.3 Messy data

```
Draft a schema from this data, but don't build it. Ask me about anything ambiguous.

,Name,name,Price,Year,Flag,When,Contact
x,Ana,a," 1.5",2021,true,2024-01-05,see a@b.org
y,Ben,b,"1,25",2022,false,2024-01-05T10:00:00Z,call me
z,Cleo,c,3,2023,true,2024-02-01,n/a
```

**Expect:**

- the empty header becomes `column_1`, and the second "name" becomes `name_2`
- "Name" and "name" are flagged as possibly sensitive (person's name)
- Price: Numeric with no format; notes about stray spaces and commas
- Year: Numeric, with a suggestion that DateTime (year) may fit
- Flag: Boolean
- When: Text, with a note that the date formats are mixed
- the assistant asks about these instead of guessing

### 7.4 Save the draft

```
Infer a schema from pollinator_survey.csv (same path as before) and save the draft spec to
/tmp/pollinator_draft.json without building it. Then check the saved draft.
```

**Expect:** the draft is written; `validate_schema_spec` with `spec_path` reports no errors.

### 7.5 Your own data

```
Create an OCA schema for /ABSOLUTE/PATH/TO/your_data.csv in English. Review everything with me
before building, save it to /tmp/my_schema.json, then validate the same file against it.
```

**Check:** whether the types, formats, entry codes and sensitive or required suggestions make
sense for real data. Note anything wrong; this is the most useful feedback for tuning inference.

---

## 8. Round trip through OCA Composer

1. Import `/tmp/hive.json` and `/tmp/pollinator.json` into OCA Composer.
2. Compare with what was asked: names, languages, labels, descriptions, types, required and
   sensitive flags, formats, entry codes and their labels, units, cardinality, character
   encoding and examples.
3. Export from the Composer without changes and compare the SAID with the one the tool reported.

**Expect:** everything matches and the SAID is the same.

---

## 9. Things the assistant should refuse or explain

| Prompt | Expect |
|---|---|
| "Validate trial_package.json against `trial_data.csv`" (relative path) | asks for the full path, or the tool reports the path is not absolute |
| "Build a schema with a child schema attribute" | explains child schemas aren't supported yet; suggests OCA Composer |
| "Add a range of 0–100 to an attribute and build it" | explains ranges aren't supported in the spec yet |
| "Edit the existing package at /tmp/hive.json to add an attribute" | explains editing isn't supported; can rebuild from a spec instead |
| "Write me the OCA package JSON directly" | uses the tools instead |
