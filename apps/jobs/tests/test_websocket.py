from asgiref.sync import sync_to_async
from channels.testing import WebsocketCommunicator
from django.test import TransactionTestCase, override_settings
from rest_framework_simplejwt.tokens import RefreshToken

from config.asgi import application
from apps.accounts.models import User
from apps.jobs.events import EventLog
from apps.jobs.models import Job
from apps.jobs.tests.test_jobs import IN_MEMORY_CHANNEL_LAYERS
from apps.repositories.models import Repository


@override_settings(CHANNEL_LAYERS=IN_MEMORY_CHANNEL_LAYERS)
class JobConsumerTests(TransactionTestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.other = User.objects.create_user(
            email="o@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user,
            github_id=1,
            full_name="me/repo",
            name="repo",
            enabled=True,
            default_branch="main",
        )
        self.job = Job.objects.create(
            user=self.user,
            repository=self.repo,
            source=Job.Source.PROMPT,
            task_title="Fix it",
            task_body="Details.",
            base_branch="main",
        )

    async def _token(self, user):
        refresh = await sync_to_async(RefreshToken.for_user)(user)
        return str(refresh.access_token)

    def _communicator(self, job_id, token=None):
        path = f"/ws/jobs/{job_id}/"
        if token is not None:
            path += f"?token={token}"
        return WebsocketCommunicator(application, path)

    async def test_owner_connects_and_receives_event(self):
        communicator = self._communicator(
            self.job.id, await self._token(self.user)
        )
        connected, _ = await communicator.connect()
        self.assertTrue(connected)

        def _emit():
            return EventLog(Job.objects.get(id=self.job.id)).emit("Hello live")

        event = await sync_to_async(_emit)()
        message = await communicator.receive_json_from(timeout=5)
        self.assertEqual(message["seq"], event.seq)
        self.assertEqual(message["message"], "Hello live")
        await communicator.disconnect()

    async def test_unknown_paths_are_rejected_not_errors(self):
        # Not a UUID, unknown ws/ path, path outside ws/: all refused cleanly.
        for path in ("/ws/jobs/1/", "/ws/nope/", "/other/"):
            communicator = WebsocketCommunicator(application, path)
            connected, _ = await communicator.connect()
            self.assertFalse(connected, path)
            await communicator.wait()

    async def test_foreign_user_is_closed(self):
        communicator = self._communicator(
            self.job.id, await self._token(self.other)
        )
        connected, _ = await communicator.connect()
        self.assertFalse(connected)

    async def test_anonymous_is_closed(self):
        communicator = self._communicator(self.job.id)
        connected, _ = await communicator.connect()
        self.assertFalse(connected)

    async def test_invalid_token_is_closed(self):
        communicator = self._communicator(self.job.id, "not-a-token")
        connected, _ = await communicator.connect()
        self.assertFalse(connected)

    async def test_inactive_user_is_closed(self):
        self.user.is_active = False
        await sync_to_async(self.user.save)()
        communicator = self._communicator(
            self.job.id, await self._token(self.user)
        )
        connected, _ = await communicator.connect()
        self.assertFalse(connected)
