// Génère Hermes/SOUL.md à partir de Hermes/SOUL.template.md et de l'aide officielle (helpTopics.js).
// Usage : npm run export-hermes
const fs = require('fs');
const path = require('path');
const { getHelpTopicKeys, formatHelpTopic } = require('./helpTopics');

const hermesDir = path.join(__dirname, '..', 'Hermes');
const templatePath = path.join(hermesDir, 'SOUL.template.md');
const outputPath = path.join(hermesDir, 'SOUL.md');

const faq = getHelpTopicKeys()
	.map((key) => formatHelpTopic(key))
	.filter(Boolean)
	.join('\n\n');

const template = fs.readFileSync(templatePath, 'utf8');
if (!template.includes('{{FAQ}}')) {
	console.error('Le modèle ne contient pas {{FAQ}} :', templatePath);
	process.exit(1);
}

fs.writeFileSync(outputPath, template.replace('{{FAQ}}', `### Aide officielle de Butler\n\n${faq}`), 'utf8');
console.log(`SOUL.md généré : ${outputPath}`);
