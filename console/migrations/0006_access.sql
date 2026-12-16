-- How a learner gets into a lab that is a machine rather than a web page: its address, and the user to sign in as. Set when a launch succeeds and the
-- pack reports them (outputs.ip, outputs.ssh_user). A lab with a web address uses instances.url as before.
ALTER TABLE instances ADD COLUMN ip TEXT;
ALTER TABLE instances ADD COLUMN ssh_user TEXT;
