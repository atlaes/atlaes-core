// Client documents (passports, signed forms, claim PDFs). Production keeps
// earlier versions of every object, so an overwrite or delete can be undone.
export const bucket = new sst.aws.Bucket('AtlaesBucket', {
  versioning: $app.stage === 'production',
});
